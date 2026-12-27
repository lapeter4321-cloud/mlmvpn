import { createHash } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { AuthRateLimiterService } from './auth-rate-limiter.service.js';

interface LimitedRequest {
  ip?: string;
}

interface LimitedResponse {
  setHeader(name: string, value: string): void;
}

/**
 * Thin Nest guard around AuthRateLimiterService. The key includes the handler
 * and route class, so each auth endpoint has its own per-client window.
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(private readonly limiter: AuthRateLimiterService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<LimitedRequest>();
    const response = http.getResponse<LimitedResponse>();
    const tracker = request.ip ?? 'unknown';
    const route = `${context.getClass().name}-${context.getHandler().name}`;
    const key = createHash('sha256').update(`${route}-${tracker}`).digest('hex');
    const decision = await this.limiter.consume(key);

    response.setHeader('X-RateLimit-Limit', String(decision.limit));
    response.setHeader(
      'X-RateLimit-Remaining',
      String(Math.max(0, decision.limit - decision.totalHits)),
    );
    response.setHeader('X-RateLimit-Reset', String(decision.resetSeconds));
    if (!decision.allowed) {
      response.setHeader('Retry-After', String(decision.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many authentication requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
