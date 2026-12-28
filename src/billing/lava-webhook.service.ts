import { createHash } from 'node:crypto';
import process from 'node:process';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { LavaSignatureVerifier } from './lava-webhook-signature.js';
import { WebhookEventsRepository } from './webhook-events.repository.js';

export type WebhookStatus = 'inbox' | 'quarantine';

export interface LavaWebhookReceipt {
  duplicate: boolean;
  status: WebhookStatus;
  eventId: string | null;
}

export interface LavaWebhookEnvelope {
  version: 3;
  eventId: string;
  eventType: string;
  createdAt: string;
  data: { object: Record<string, unknown> };
}

const KNOWN_EVENT_TYPES = new Set([
  'payment.success',
  'payment.failed',
  'donation.success',
  'donation.failure',
  'subscription.recurring.payment.success',
  'subscription.recurring.payment.failed',
  'subscription.cancelled',
  'subscription.expired',
  'refund.success',
  'chargeback.initiated',
]);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const HEADER_NAMES = [
  'content-type',
  'user-agent',
  'lava-signature',
  'lava-event-id',
  'lava-event-type',
  'lava-delivery-attempt',
] as const;
const MAX_EVENT_ID_LENGTH = 128;
const MAX_EVENT_TYPE_LENGTH = 128;
const MAX_INT32 = 2_147_483_647;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function isWellFormedString(value: string): boolean {
  if (value.includes('\u0000')) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return false;
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * PostgreSQL jsonb rejects NUL and malformed Unicode, and text columns reject
 * NUL. Anything that cannot be stored verbatim is still preserved in the raw
 * base64 body and the event is quarantined instead of causing a 500.
 */
function isJsonbSafe(value: unknown, depth = 0): boolean {
  if (depth > 100) {
    return false;
  }
  if (value === null) {
    return true;
  }
  if (typeof value === 'string') {
    return isWellFormedString(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value === 'boolean') {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((item) => isJsonbSafe(item, depth + 1));
  }
  if (isRecord(value)) {
    return Object.entries(value).every(
      ([key, item]) =>
        isWellFormedString(key) && isJsonbSafe(item, depth + 1),
    );
  }
  return false;
}

function safeBoundedText(
  value: string | null,
  maximumLength: number,
): { value: string | null; tooLong: boolean; invalid: boolean } {
  if (value === null) {
    return { value: null, tooLong: false, invalid: false };
  }
  if (!isWellFormedString(value)) {
    return { value: null, tooLong: false, invalid: true };
  }
  if (value.length > maximumLength) {
    return { value: null, tooLong: true, invalid: false };
  }
  return { value, tooLong: false, invalid: false };
}

function safeInt32(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= -2_147_483_648 &&
    value <= MAX_INT32
    ? value
    : null;
}

function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = DATE_TIME_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hour, minute, second, 0);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return false;
  }
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) {
      return false;
    }
  }
  return Number.isFinite(Date.parse(value));
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return nonEmptyString(value[0])?.trim() ?? null;
  }
  return nonEmptyString(value)?.trim() ?? null;
}

function parseDeliveryAttempt(header: string | null): {
  value: number | null;
  valid: boolean;
} {
  if (!header || !/^[1-9][0-9]{0,9}$/.test(header)) {
    return { value: null, valid: false };
  }
  const value = Number(header);
  if (!Number.isSafeInteger(value) || value > MAX_INT32) {
    return { value: null, valid: false };
  }
  return { value, valid: true };
}

function readSecrets(): string[] {
  return (process.env.LAVA_WEBHOOK_AUTH ?? '')
    .split(/[,\s]+/)
    .map((secret) => secret.trim())
    .filter((secret) => secret.length > 0);
}

function decodeUtf8(rawBody: Buffer): {
  valid: boolean;
  text: string;
} {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { valid: true, text: decoder.decode(rawBody) };
  } catch {
    return { valid: false, text: rawBody.toString('utf8') };
  }
}

function normalizedEnvelope(payload: unknown): LavaWebhookEnvelope | null {
  if (!isRecord(payload)) {
    return null;
  }
  const eventId = nonEmptyString(payload.eventId);
  const eventType = nonEmptyString(payload.eventType);
  const createdAt = nonEmptyString(payload.createdAt);
  const data = isRecord(payload.data) ? payload.data : null;
  const object = data && isRecord(data.object) ? data.object : null;
  if (
    payload.version !== 3 ||
    !eventId ||
    !UUID_PATTERN.test(eventId) ||
    !eventType ||
    !createdAt ||
    !isIsoDateTime(createdAt) ||
    !object
  ) {
    return null;
  }
  return {
    version: 3,
    eventId,
    eventType,
    createdAt,
    data: { object },
  };
}

@Injectable()
export class LavaWebhookService {
  constructor(
    private readonly events: WebhookEventsRepository,
    private readonly signatures: LavaSignatureVerifier,
  ) {}

  async receive(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<LavaWebhookReceipt> {
    if (!rawBody) {
      throw new BadRequestException('Raw webhook body is missing');
    }
    const secrets = readSecrets();
    if (secrets.length === 0) {
      throw new ServiceUnavailableException(
        'Lava webhook secret is not configured',
      );
    }
    const signatureHeader = headerValue(headers, 'lava-signature');
    const verification = this.signatures.verify(
      rawBody,
      signatureHeader,
      secrets,
    );
    if (!verification.valid) {
      throw new UnauthorizedException('Invalid Lava webhook signature');
    }

    const headerEventId = headerValue(headers, 'lava-event-id');
    const headerEventType = headerValue(headers, 'lava-event-type');
    const deliveryAttemptHeader = headerValue(
      headers,
      'lava-delivery-attempt',
    );
    const deliveryAttempt = parseDeliveryAttempt(deliveryAttemptHeader);
    const decoded = decodeUtf8(rawBody);
    let parsed = false;
    let payload: unknown = null;
    if (decoded.valid) {
      try {
        payload = JSON.parse(decoded.text);
        parsed = true;
      } catch {
        parsed = false;
      }
    }
    const envelope = normalizedEnvelope(payload);
    const payloadRecord = isRecord(payload) ? payload : null;
    const bodyEventId =
      payloadRecord && nonEmptyString(payloadRecord.eventId)
        ? nonEmptyString(payloadRecord.eventId)
        : null;
    const bodyEventType =
      payloadRecord && nonEmptyString(payloadRecord.eventType)
        ? nonEmptyString(payloadRecord.eventType)
        : null;

    const headerId = safeBoundedText(headerEventId, MAX_EVENT_ID_LENGTH);
    const bodyId = safeBoundedText(bodyEventId, MAX_EVENT_ID_LENGTH);
    const headerType = safeBoundedText(
      headerEventType,
      MAX_EVENT_TYPE_LENGTH,
    );
    const bodyType = safeBoundedText(bodyEventType, MAX_EVENT_TYPE_LENGTH);
    const eventId = headerId.value ?? bodyId.value;
    const eventType = headerType.value ?? bodyType.value;
    const rawBodySha256 = createHash('sha256').update(rawBody).digest('hex');
    const dedupeKey = eventId
      ? `lava:event:${eventId}`
      : `lava:raw:${rawBodySha256}`;

    const storedHeaders: Record<string, string | null> = {};
    let headersNotStorable = false;
    for (const name of HEADER_NAMES) {
      const value = headerValue(headers, name);
      if (value !== null && !isJsonbSafe(value)) {
        storedHeaders[name] = null;
        headersNotStorable = true;
      } else {
        storedHeaders[name] = value;
      }
    }

    const payloadStorable = parsed && isJsonbSafe(payload);
    const envelopeStorable = envelope !== null && isJsonbSafe(envelope);
    let quarantineReason: string | null = null;
    if (!parsed) {
      quarantineReason = 'invalid_json';
    } else if (!envelope) {
      quarantineReason = 'invalid_envelope';
    } else if (headerId.tooLong || bodyId.tooLong) {
      quarantineReason = 'event_id_too_long';
    } else if (headerType.tooLong || bodyType.tooLong) {
      quarantineReason = 'event_type_too_long';
    } else if (headerId.invalid || bodyId.invalid) {
      quarantineReason = 'invalid_event_id';
    } else if (headerType.invalid || bodyType.invalid) {
      quarantineReason = 'invalid_event_type';
    } else if (!deliveryAttempt.valid) {
      quarantineReason = 'invalid_delivery_attempt';
    } else if (!headerEventId) {
      quarantineReason = 'missing_event_id_header';
    } else if (headerEventId !== envelope.eventId) {
      quarantineReason = 'event_id_header_mismatch';
    } else if (!headerEventType) {
      quarantineReason = 'missing_event_type_header';
    } else if (headerEventType !== envelope.eventType) {
      quarantineReason = 'event_type_header_mismatch';
    } else if (!payloadStorable || !envelopeStorable) {
      quarantineReason = 'payload_not_jsonb_safe';
    } else if (headersNotStorable) {
      quarantineReason = 'headers_not_jsonb_safe';
    } else if (!KNOWN_EVENT_TYPES.has(envelope.eventType)) {
      quarantineReason = 'unknown_event_type';
    }

    const stored = await this.events.store({
      provider: 'lava',
      eventId,
      eventType,
      eventVersion:
        safeInt32(envelope?.version ?? payloadRecord?.version) ?? null,
      providerCreatedAt: envelope ? new Date(envelope.createdAt) : null,
      deliveryAttempt: deliveryAttempt.value,
      dedupeKey,
      rawBody:
        decoded.valid && !decoded.text.includes('\u0000')
          ? decoded.text
          : null,
      rawBodyBase64: rawBody.toString('base64'),
      rawBodySha256,
      headers: storedHeaders,
      signatureVerified: true,
      status: quarantineReason ? 'quarantine' : 'inbox',
      quarantineReason,
      payload: payloadStorable ? payload : null,
      normalizedEvent: envelopeStorable ? envelope : null,
    });

    return {
      duplicate: !stored.created,
      status: stored.event.status,
      eventId: stored.event.eventId,
    };
  }
}
