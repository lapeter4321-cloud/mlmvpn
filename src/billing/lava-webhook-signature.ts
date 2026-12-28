import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

export type LavaSignatureFailureReason =
  | 'missing_header'
  | 'malformed_header'
  | 'timestamp_out_of_window'
  | 'signature_mismatch';

export type LavaSignatureVerification =
  | { valid: true; timestamp: number }
  | { valid: false; reason: LavaSignatureFailureReason };

const REPLAY_WINDOW_SECONDS = 5 * 60;
const HEX_SIGNATURE = /^[0-9a-f]{64}$/i;

/**
 * Lava Webhooks v3: HMAC-SHA256 over `t + "." + raw body`, using the whole
 * whsec_… secret as UTF-8 bytes. Several v1 values and several configured
 * secrets are checked to support the documented 24-hour rotation overlap.
 */
@Injectable()
export class LavaSignatureVerifier {
  verify(
    rawBody: Buffer,
    header: string | null | undefined,
    secrets: readonly string[],
    nowMs = Date.now(),
  ): LavaSignatureVerification {
    if (!header) {
      return { valid: false, reason: 'missing_header' };
    }
    const parsed = parseSignatureHeader(header);
    if (!parsed) {
      return { valid: false, reason: 'malformed_header' };
    }
    if (
      Math.abs(Math.floor(nowMs / 1000) - parsed.timestamp) >
      REPLAY_WINDOW_SECONDS
    ) {
      return { valid: false, reason: 'timestamp_out_of_window' };
    }

    const signedPrefix = Buffer.from(`${parsed.timestamp}.`, 'utf8');
    for (const secret of secrets) {
      if (!secret) {
        continue;
      }
      const expected = createHmac('sha256', Buffer.from(secret, 'utf8'))
        .update(signedPrefix)
        .update(rawBody)
        .digest();
      for (const signature of parsed.signatures) {
        if (
          signature.length === expected.length &&
          timingSafeEqual(signature, expected)
        ) {
          return { valid: true, timestamp: parsed.timestamp };
        }
      }
    }
    return { valid: false, reason: 'signature_mismatch' };
  }
}

function parseSignatureHeader(
  header: string,
): { timestamp: number; signatures: Buffer[] } | null {
  let timestamp: number | null = null;
  const signatures: Buffer[] = [];
  for (const part of header.split(',').map((value) => value.trim())) {
    if (!part) {
      continue;
    }
    const separator = part.indexOf('=');
    if (separator <= 0) {
      return null;
    }
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') {
      if (
        timestamp !== null ||
        !/^[0-9]+$/.test(value) ||
        !Number.isSafeInteger(Number(value))
      ) {
        return null;
      }
      timestamp = Number(value);
    } else if (key === 'v1') {
      if (!HEX_SIGNATURE.test(value)) {
        return null;
      }
      signatures.push(Buffer.from(value, 'hex'));
    }
  }
  if (timestamp === null || signatures.length === 0) {
    return null;
  }
  return { timestamp, signatures };
}
