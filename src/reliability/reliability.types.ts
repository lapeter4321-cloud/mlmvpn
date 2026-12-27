import { z } from 'zod';

export const reliabilityEffectSchema = z.strictObject({
  requestId: z.uuid().optional(),
  label: z.string().trim().min(1).max(200),
});

export type ReliabilityEffectPayload = z.infer<typeof reliabilityEffectSchema>;
