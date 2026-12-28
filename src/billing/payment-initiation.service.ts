import process from 'node:process';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { loadEnv } from '../config/env.js';
import { DatabaseService } from '../db/database.service.js';
import { IntegrationIncidentService } from './integration-incident.service.js';
import { LavaClient } from './lava/lava.client.js';
import type { LavaCallResult } from './lava/lava.types.js';
import { toMinorUnits } from './money.js';
import { BillingRepository } from './billing.repository.js';
import { BillingPaymentCommandRepository } from './payment-command.repository.js';
import { PaymentRateLimiterService } from './payment-rate-limiter.service.js';
import { UsersRepository } from '../users/users.repository.js';
import type { billingPaymentIntents } from './schema.js';

export type PaymentVariant = 'one_time' | 'recurring';
export type PaymentInitiationStatus =
  | 'pending'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export interface PaymentInitiationResult {
  paymentIntentId: string;
  variant: PaymentVariant;
  status: PaymentInitiationStatus;
  paymentUrl: string | null;
  replayed: boolean;
}

type IntentRow = typeof billingPaymentIntents.$inferSelect;

function safeText(value: string, limit = 500): string {
  return value
    .split(String.fromCharCode(0))
    .join('')
    .slice(0, limit);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Production checkout initiation for the owner-approved 30-day tariff.
 *
 * The internal intent and payment command are committed before Lava is called.
 * The command is the durable record of the external operation: a replayed
 * idempotency key never makes a second invoice call, and pending commands from
 * a crash are moved to unknown and handed to reconciliation.
 */
@Injectable()
export class PaymentInitiationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly billing: BillingRepository,
    private readonly commands: BillingPaymentCommandRepository,
    private readonly users: UsersRepository,
    private readonly lava: LavaClient,
    private readonly incidents: IntegrationIncidentService,
    private readonly rateLimiter: PaymentRateLimiterService,
  ) {}

  async createPayment(
    accountId: string,
    variant: PaymentVariant,
    idempotencyKey: string | undefined,
  ): Promise<PaymentInitiationResult> {
    if (variant !== 'one_time' && variant !== 'recurring') {
      throw new BadRequestException('Unsupported payment variant');
    }
    const key = this.validateIdempotencyKey(idempotencyKey);
    const intentKey = `billing-payment:${accountId}:${key}`;

    const existingIntent =
      await this.billing.findPaymentIntentByIdempotencyKey(intentKey);
    if (existingIntent) {
      return this.replay(existingIntent, variant);
    }

    const user = await this.users.findById(accountId);
    if (!user || user.status !== 'active') {
      throw new ConflictException({
        code: 'account_not_active',
        message: 'An active account is required to create a payment',
      });
    }
    if (!user.billingEmail) {
      throw new ConflictException({
        code: 'billing_email_required',
        message: 'Set billing_email before creating a payment',
      });
    }

    const tariff = this.tariff(variant);
    const limit = await this.rateLimiter.consume(accountId);
    if (!limit.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          code: 'payment_rate_limited',
          message: 'Too many payment initiations',
          retryAfterSeconds: limit.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const created = await this.database.db.transaction(async (tx) => {
      const result = await this.billing.createPaymentIntentInTransaction(tx, {
        accountId,
        provider: 'lava',
        idempotencyKey: intentKey,
        offerId: tariff.offerId,
        amountMinor: tariff.amountMinor,
        currency: tariff.currency,
        type: variant === 'recurring' ? 'subscription' : 'one_time',
        status: 'new',
      });
      if (!result.created) {
        const command = await this.commands.findByPaymentIntentIdInTransaction(
          tx,
          result.paymentIntent.id,
        );
        if (!command) {
          throw new ConflictException(
            'Payment intent exists without a payment command',
          );
        }
        return {
          intent: result.paymentIntent,
          command,
          created: false,
        };
      }
      const command = await this.commands.createInTransaction(tx, {
        paymentIntentId: result.paymentIntent.id,
        accountId,
        provider: 'lava',
        variant,
        offerId: tariff.offerId,
        amountMinor: tariff.amountMinor,
        currency: tariff.currency,
      });
      return { intent: result.paymentIntent, command, created: true };
    });

    if (!created.created) {
      return this.resultFor(created.intent, created.command, true);
    }

    const provider = await this.lava.createInvoice({
      email: user.billingEmail,
      offerId: tariff.offerId,
      currency: tariff.currency,
      periodicity: variant === 'recurring' ? 'MONTHLY' : 'ONE_TIME',
    });
    return this.applyProviderResult(
      created.intent,
      created.command,
      provider,
      tariff,
    );
  }

  async recoverStalePaymentCommands(limit = 20): Promise<number> {
    const cutoff = new Date(Date.now() - 5 * 60_000);
    const candidates = await this.commands.findStalePending(cutoff, limit);
    let recovered = 0;
    for (const candidate of candidates) {
      const changed = await this.database.db.transaction(async (tx) => {
        const command = await this.commands.findByIdInTransaction(
          tx,
          candidate.id,
        );
        if (!command || command.status !== 'pending') {
          return false;
        }
        const update = await this.commands.updateInTransaction(tx, command.id, {
          status: 'unknown',
          errorKind: 'process_interrupted',
          errorMessage: 'Payment creation command interrupted before completion',
        });
        if (!update.applied || update.command.status !== 'unknown') {
          return false;
        }
        const intent = await this.billing.findPaymentIntentByIdInTransaction(
          tx,
          command.paymentIntentId,
        );
        if (intent?.status === 'new') {
          await this.billing.updatePaymentIntentInTransaction(tx, intent.id, {
            status: 'unknown',
          });
        }
        return true;
      });
      if (!changed) {
        continue;
      }
      recovered += 1;
      await this.incidents.record({
        provider: 'lava',
        type: 'payment_initiation',
        dedupeKey: `lava:payment-command:${candidate.id}`,
        accountId: candidate.accountId,
        reason: 'payment_command_process_interrupted',
        details: { paymentIntentId: candidate.paymentIntentId },
      });
    }
    return recovered;
  }

  private validateIdempotencyKey(value: string | undefined): string {
    const key = typeof value === 'string' ? value.trim() : '';
    if (key.length === 0 || key.length > 128 || key.includes('\u0000')) {
      throw new BadRequestException(
        'Idempotency-Key header must be 1..128 characters',
      );
    }
    return key;
  }

  private tariff(variant: PaymentVariant): {
    offerId: string;
    amountMinor: number;
    currency: 'RUB' | 'USD' | 'EUR';
  } {
    const env = loadEnv(process.env);
    const offerId =
      variant === 'recurring'
        ? env.LAVA_OFFER_ID_RECURRING
        : env.LAVA_OFFER_ID_ONE_TIME;
    if (!offerId) {
      throw new ServiceUnavailableException({
        code: 'payment_tariff_not_configured',
        message: 'Lava offer ID for the selected tariff is not configured',
      });
    }
    return {
      offerId,
      amountMinor: env.LAVA_TARIFF_PRICE_MINOR,
      currency: env.LAVA_TARIFF_CURRENCY,
    };
  }

  private async replay(
    intent: IntentRow,
    variant: PaymentVariant,
  ): Promise<PaymentInitiationResult> {
    const command = await this.commands.findByPaymentIntentId(intent.id);
    if (!command) {
      throw new ConflictException(
        'Payment intent exists without a payment command',
      );
    }
    if (command.variant !== variant) {
      throw new ConflictException(
        'Idempotency key belongs to a different tariff variant',
      );
    }
    return this.resultFor(intent, command, true);
  }

  private async applyProviderResult(
    intent: IntentRow,
    command: Awaited<
      ReturnType<BillingPaymentCommandRepository['findByPaymentIntentId']>
    >,
    result: LavaCallResult<{ id: string; paymentUrl: string | null; amountTotal: { amount: number | null; currency: string | null } | null }>,
    tariff: { amountMinor: number; currency: string },
  ): Promise<PaymentInitiationResult> {
    if (!command) {
      throw new Error('Payment command disappeared during creation');
    }
    if (result.status === 'success') {
      const amount = result.data.amountTotal?.amount;
      const currency = result.data.amountTotal?.currency;
      const paymentUrl = result.data.paymentUrl;
      const providerAmount =
        typeof amount === 'number' && Number.isFinite(amount)
          ? toMinorUnits(amount)
          : null;
      const valid =
        typeof paymentUrl === 'string' &&
        isHttpsUrl(paymentUrl) &&
        providerAmount === tariff.amountMinor &&
        currency === tariff.currency;
      if (!valid || typeof paymentUrl !== 'string') {
        return this.finish(
          intent,
          command,
          'unknown',
          {
            errorKind: 'invalid_invoice_response',
            errorMessage: 'Lava invoice amount/currency or payment URL is invalid',
          },
          { providerPaymentIntentId: result.data.id },
        );
      }
      return this.finish(
        intent,
        command,
        'succeeded',
        {
          providerPaymentIntentId: result.data.id,
        },
        {
          providerPaymentIntentId: result.data.id,
          paymentUrl,
        },
      );
    }
    if (result.status === 'rejected') {
      return this.finish(intent, command, 'failed', {
        errorKind: result.error.kind,
        errorMessage: safeText(result.error.message),
      });
    }
    return this.finish(intent, command, 'unknown', {
      errorKind: result.error.kind,
      errorMessage: safeText(result.error.message),
    });
  }

  private async finish(
    intent: IntentRow,
    command: NonNullable<
      Awaited<ReturnType<BillingPaymentCommandRepository['findByPaymentIntentId']>>
    >,
    commandStatus: 'succeeded' | 'failed' | 'unknown',
    commandPatch: {
      providerPaymentIntentId?: string;
      errorKind?: string;
      errorMessage?: string;
    },
    intentPatch: {
      providerPaymentIntentId?: string;
      paymentUrl?: string;
    } = {},
  ): Promise<PaymentInitiationResult> {
    const outcome = await this.database.db.transaction(async (tx) => {
      const transition = await this.commands.updateInTransaction(
        tx,
        command.id,
        {
          status: commandStatus,
          ...commandPatch,
        },
      );
      // A concurrent stale-command recovery may already have moved the
      // command to unknown. Only apply the intent transition when the guarded
      // pending -> terminal update actually won.
      if (!transition.applied || transition.command.status !== commandStatus) {
        return { command: transition.command, applied: false };
      }
      if (commandStatus === 'succeeded') {
        await this.billing.updatePaymentIntentInTransaction(tx, intent.id, {
          ...intentPatch,
          status: 'pending',
        });
      } else {
        await this.billing.updatePaymentIntentInTransaction(tx, intent.id, {
          ...intentPatch,
          status: commandStatus === 'failed' ? 'failed' : 'unknown',
        });
      }
      return { command: transition.command, applied: true };
    });
    const updated = outcome.command;
    if (!outcome.applied) {
      const intentAfter = await this.billing.findPaymentIntentById(intent.id);
      if (!intentAfter) {
        throw new Error('Payment intent disappeared');
      }
      return this.resultFor(intentAfter, updated, false);
    }
    if (commandStatus === 'unknown') {
      await this.incidents.record({
        provider: 'lava',
        type: 'payment_initiation',
        dedupeKey: `lava:payment-command:${command.id}`,
        accountId: command.accountId,
        reason: commandPatch.errorKind ?? 'payment_result_unknown',
        details: { paymentIntentId: intent.id },
      });
    }
    const intentAfter = await this.billing.findPaymentIntentById(intent.id);
    if (!intentAfter) {
      throw new Error('Payment intent disappeared');
    }
    return this.resultFor(intentAfter, updated, false);
  }

  private resultFor(
    intent: IntentRow,
    command: NonNullable<
      Awaited<ReturnType<BillingPaymentCommandRepository['findByPaymentIntentId']>>
    >,
    replayed: boolean,
  ): PaymentInitiationResult {
    if (command.status === 'pending') {
      return {
        paymentIntentId: intent.id,
        variant: command.variant,
        status: 'pending',
        paymentUrl: null,
        replayed,
      };
    }
    if (command.status === 'failed') {
      return {
        paymentIntentId: intent.id,
        variant: command.variant,
        status: 'failed',
        paymentUrl: null,
        replayed,
      };
    }
    if (command.status === 'unknown') {
      return {
        paymentIntentId: intent.id,
        variant: command.variant,
        status: 'unknown',
        paymentUrl: null,
        replayed,
      };
    }
    return {
      paymentIntentId: intent.id,
      variant: command.variant,
      status:
        intent.status === 'new' || intent.status === 'unknown'
          ? 'unknown'
          : intent.status,
      paymentUrl: intent.paymentUrl,
      replayed,
    };
  }
}
