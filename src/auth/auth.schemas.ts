import { z } from 'zod';

export const magicLinkRequestSchema = z.strictObject({
  email: z.email(),
  redirectTo: z.string().startsWith('/').optional(),
  referralToken: z.string().trim().min(1).max(256).optional(),
});

export type MagicLinkRequest = z.infer<typeof magicLinkRequestSchema>;

export const magicLinkConsumeSchema = z.strictObject({
  token: z.string().min(1).max(2048),
});

export type MagicLinkConsumeRequest = z.infer<typeof magicLinkConsumeSchema>;

export const magicLinkCodeSchema = z.strictObject({
  email: z.email(),
  code: z.string().min(1).max(64),
});

export const billingEmailUpdateSchema = z.strictObject({
  billingEmail: z.email().nullable(),
});

export type MagicLinkCodeRequest = z.infer<typeof magicLinkCodeSchema>;
