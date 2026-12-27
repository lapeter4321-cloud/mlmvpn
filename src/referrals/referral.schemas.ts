import { z } from 'zod';

export const referralAttachSchema = z.object({
  token: z.string().trim().min(1).max(256),
});

export type ReferralAttachRequest = z.infer<typeof referralAttachSchema>;
