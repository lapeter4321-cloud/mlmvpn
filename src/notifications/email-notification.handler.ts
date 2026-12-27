import { Injectable } from '@nestjs/common';
import { MailError, Mailer, html } from '@nestjs/mail';
import {
  NonRetryableMessageError,
  OnOutboxMessage,
  type OutboxHandlerContext,
} from '@nestjs/outbox';
import {
  NOTIFICATION_EMAIL_CONSUMER,
  NOTIFICATION_EMAIL_TOPIC,
} from './notification.constants.js';
import { emailNotificationSchema } from './notification.types.js';

@Injectable()
export class EmailNotificationHandler {
  constructor(private readonly mailer: Mailer) {}

  @OnOutboxMessage(NOTIFICATION_EMAIL_TOPIC, { consumer: NOTIFICATION_EMAIL_CONSUMER })
  async handle(
    payload: unknown,
    { message, signal }: OutboxHandlerContext,
  ): Promise<void> {
    const parsed = emailNotificationSchema.safeParse(payload);
    if (!parsed.success) {
      throw new NonRetryableMessageError('Invalid email notification payload', {
        cause: parsed.error,
      });
    }

    try {
      await this.mailer.send({
        to: parsed.data.to,
        subject: parsed.data.subject,
        html: html`
          <p>Hello ${parsed.data.name},</p>
          <p>This is the reliability spike's outbox mail path.</p>
        `,
        idempotencyKey: message.id,
        signal,
        // The outbox owns retries and dead-lettering for this local handler.
        retry: false,
      });
    } catch (error) {
      if (error instanceof MailError && error.permanent) {
        throw new NonRetryableMessageError(error.message, { cause: error });
      }
      throw error;
    }
  }
}
