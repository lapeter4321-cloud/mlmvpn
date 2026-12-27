import { Module } from '@nestjs/common';
import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';
import { AuthRateLimiterService } from './auth-rate-limiter.service.js';

@Module({
  providers: [AuthRateLimiterService, AuthRateLimitGuard],
  exports: [AuthRateLimitGuard, AuthRateLimiterService],
})
export class AuthRateLimitModule {}
