import { z } from 'zod';

export const echoRequestSchema = z.strictObject({
  message: z.string().min(1).max(200),
});

export type EchoRequest = z.infer<typeof echoRequestSchema>;

export const echoResponseSchema = z.strictObject({
  message: z.string(),
});

export type EchoResponse = z.infer<typeof echoResponseSchema>;
