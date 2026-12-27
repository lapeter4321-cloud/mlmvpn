import { z } from 'zod';

export const emailNotificationSchema = z.strictObject({
  to: z.email(),
  subject: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
});

export type EmailNotification = z.infer<typeof emailNotificationSchema>;
