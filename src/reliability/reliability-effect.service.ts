import { Injectable } from '@nestjs/common';
import { OutboxInbox, type OutboxMessage } from '@nestjs/outbox';
import { DatabaseService } from '../db/database.service.js';
import { RELIABILITY_EFFECT_CONSUMER } from './reliability.constants.js';
import { reliabilityEffectSchema } from './reliability.types.js';
import { reliabilityEffects } from './schema.js';

export interface AppliedEffect {
  duplicate: boolean;
  effectId: string | null;
}

/**
 * Consumer-side transaction: the inbox row and the probe effect commit together.
 * A BullMQ redelivery of the same message therefore cannot create a second effect.
 */
@Injectable()
export class ReliabilityEffectService {
  constructor(
    private readonly database: DatabaseService,
    private readonly inbox: OutboxInbox,
  ) {}

  async apply(message: OutboxMessage): Promise<AppliedEffect> {
    const parsed = reliabilityEffectSchema.safeParse(message.payload);
    if (!parsed.success) {
      throw new Error(`Invalid reliability effect payload: ${parsed.error.message}`);
    }

    return this.database.db.transaction(async (tx) => {
      const outcome = await this.inbox.processInTransaction(
        tx,
        RELIABILITY_EFFECT_CONSUMER,
        message.id,
        async () => {
          const [effect] = await tx
            .insert(reliabilityEffects)
            .values({
              messageId: message.id,
              topic: message.topic,
              payload: parsed.data,
            })
            .returning({ id: reliabilityEffects.id });
          if (!effect) {
            throw new Error('reliability_effects insert returned no row');
          }
          return effect;
        },
      );
      if (outcome.duplicate) {
        return { duplicate: true, effectId: null };
      }
      return { duplicate: false, effectId: outcome.result.id };
    });
  }
}
