import { Module } from '@nestjs/common';
import { EmailNotificationHandler } from './email-notification.handler.js';

@Module({
  providers: [EmailNotificationHandler],
})
export class NotificationsModule {}
