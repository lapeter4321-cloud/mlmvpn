import { z } from 'zod';

/**
 * Durable domain event emitted when a user deletes their account. M3 consumes
 * it to cancel any active Lava subscription; M1-04 only guarantees the event is
 * committed with the deletion and survives restart.
 */
export const ACCOUNT_DELETED_TOPIC = 'account.deleted';

export const accountDeletedSchema = z.strictObject({
  userId: z.uuid(),
  deletedAt: z.iso.datetime(),
});

export type AccountDeletedPayload = z.infer<typeof accountDeletedSchema>;
