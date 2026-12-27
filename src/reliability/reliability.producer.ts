import { Injectable } from '@nestjs/common';
import { Outbox } from '@nestjs/outbox';
import { z } from 'zod';
import { DatabaseService } from '../db/database.service.js';
import {
  emailNotificationSchema,
  type EmailNotification,
} from '../notifications/notification.types.js';
import { NOTIFICATION_EMAIL_TOPIC } from '../notifications/notification.constants.js';
import { RELIABILITY_EFFECT_TOPIC } from './reliability.constants.js';
import { reliabilityRequests } from './schema.js';

const labelSchema = z.string().trim().min(1).max(200);

export interface EnqueuedProbe {
  requestId: string;
  messageId: string;
}

/**
 * Thin producer of the reliability spike's probe events. It is the only place that
 * couples a business write to an outbox message, and it does so in one transaction.
 */
@Injectable()
export class ReliabilityProducer {
  constructor(
    private readonly database: DatabaseService,
    private readonly outbox: Outbox,
  ) {}

  async createEffect(label: string): Promise<EnqueuedProbe> {
    const checked = labelSchema.parse(label);
    const probe = await this.database.db.transaction(async (tx) => {
      const [request] = await tx
        .insert(reliabilityRequests)
        .values({ label: checked })
        .returning({ id: reliabilityRequests.id });
      if (!request) {
        throw new Error('reliability_requests insert returned no row');
      }
      const message = await this.outbox.add(tx, {
        topic: RELIABILITY_EFFECT_TOPIC,
        payload: { requestId: request.id, label: checked },
      });
      return { requestId: request.id, messageId: message.id };
    });
    this.outbox.notify();
    return probe;
  }

  async createEmail(
    label: string,
    email: EmailNotification,
  ): Promise<EnqueuedProbe> {
    const checkedLabel = labelSchema.parse(label);
    const checkedEmail = emailNotificationSchema.parse(email);
    const probe = await this.database.db.transaction(async (tx) => {
      const [request] = await tx
        .insert(reliabilityRequests)
        .values({ label: checkedLabel })
        .returning({ id: reliabilityRequests.id });
      if (!request) {
        throw new Error('reliability_requests insert returned no row');
      }
      const message = await this.outbox.add(tx, {
        topic: NOTIFICATION_EMAIL_TOPIC,
        payload: checkedEmail,
      });
      return { requestId: request.id, messageId: message.id };
    });
    this.outbox.notify();
    return probe;
  }
}
