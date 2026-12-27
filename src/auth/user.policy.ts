import { Policy } from '@nestjs/authorization';
import type { User } from '../users/user.js';

@Policy()
export class UserPolicy {
  readSelf(user: User | null): boolean {
    return user?.status === 'active';
  }
}
