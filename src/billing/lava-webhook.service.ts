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
const HEADER_NAMES = [
  'content-type',
  'user-agent',
  'lava-signature',
  'lava-event-id',
  'lava-event-type',
  'lava-delivery-attempt',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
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

function parseDeliveryAttempt(value: string | null): number | null {
  if (!value || !/^[0-9]+$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readSecrets(): string[] {
  return (process.env.LAVA_WEBHOOK_AUTH ?? '')
    .split(/[,\s]+/)
    .map((secret) => secret.trim())
    .filter((secret) => secret.length > 0);
}

function parsePayload(rawBody: Buffer): {
  parsed: boolean;
  payload: unknown;
} {
  try {
    return { parsed: true, payload: JSON.parse(rawBody.toString('utf8')) };
  } catch {
    return { parsed: false, payload: null };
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
    !Number.isFinite(Date.parse(createdAt)) ||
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
      throw new ServiceUnavailableException('Lava webhook secret is not configured');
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
    const { parsed, payload } = parsePayload(rawBody);
    const envelope = normalizedEnvelope(payload);
    const bodyEventId =
      isRecord(payload) && nonEmptyString(payload.eventId)
        ? nonEmptyString(payload.eventId)
        : null;
    const bodyEventType =
      isRecord(payload) && nonEmptyString(payload.eventType)
        ? nonEmptyString(payload.eventType)
        : null;

    const eventId = headerEventId ?? bodyEventId;
    const eventType = headerEventType ?? bodyEventType;
    let quarantineReason: string | null = null;
    if (!parsed) {
      quarantineReason = 'invalid_json';
    } else if (!envelope) {
      quarantineReason = 'invalid_envelope';
    } else if (!headerEventId) {
      quarantineReason = 'missing_event_id_header';
    } else if (headerEventId !== envelope.eventId) {
      quarantineReason = 'event_id_header_mismatch';
    } else if (!headerEventType) {
      quarantineReason = 'missing_event_type_header';
    } else if (headerEventType !== envelope.eventType) {
      quarantineReason = 'event_type_header_mismatch';
    } else if (!KNOWN_EVENT_TYPES.has(envelope.eventType)) {
      quarantineReason = 'unknown_event_type';
    }

    const payloadRecord = isRecord(payload) ? payload : null;
    const providerCreatedAt =
      envelope && Number.isFinite(Date.parse(envelope.createdAt))
        ? new Date(envelope.createdAt)
        : null;
    const storedHeaders: Record<string, string | null> = {};
    for (const name of HEADER_NAMES) {
      storedHeaders[name] = headerValue(headers, name);
    }

    const stored = await this.events.store({
      provider: 'lava',
      eventId,
      eventType,
      eventVersion:
        envelope?.version ??
        (payloadRecord && Number.isInteger(payloadRecord.version)
          ? Number(payloadRecord.version)
          : null),
      providerCreatedAt,
      deliveryAttempt: parseDeliveryAttempt(
        headerValue(headers, 'lava-delivery-attempt'),
      ),
      rawBody: rawBody.toString('utf8'),
      headers: storedHeaders,
      signatureVerified: true,
      status: quarantineReason ? 'quarantine' : 'inbox',
      quarantineReason,
      payload,
      normalizedEvent: envelope,
    });

    return {
      duplicate: !stored.created,
      status: stored.event.status,
      eventId: stored.event.eventId,
    };
  }
}
