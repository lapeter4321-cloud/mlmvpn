import process from 'node:process';
import type { IncomingMessage } from 'node:http';
import {
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  RawBody,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { LavaWebhookService } from './lava-webhook.service.js';

type WebhookRequest = RawBodyRequest<IncomingMessage> & {
  secure?: boolean;
};

@Public()
@Controller('webhooks/lava')
export class LavaWebhookController {
  constructor(private readonly webhooks: LavaWebhookService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async receive(
    @RawBody() rawBody: Buffer | undefined,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Req() request: WebhookRequest,
  ) {
    if (process.env.NODE_ENV === 'production' && !isHttps(request)) {
      throw new ForbiddenException('Lava webhook requires HTTPS');
    }
    return this.webhooks.receive(rawBody, headers);
  }
}

function isHttps(request: WebhookRequest): boolean {
  if (request.secure === true) {
    return true;
  }
  const forwarded = request.headers['x-forwarded-proto'];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return typeof value === 'string' && value.split(',')[0]?.trim() === 'https';
}
