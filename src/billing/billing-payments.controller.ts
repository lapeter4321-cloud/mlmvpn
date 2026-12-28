import {
  Body,
  Controller,
  Headers,
  Post,
  Res,
} from '@nestjs/common';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { z } from 'zod';
import type { User } from '../users/user.js';
import { BillingPolicy } from './billing.policy.js';
import { PaymentInitiationService } from './payment-initiation.service.js';

const initiatePaymentSchema = z.strictObject({
  variant: z.enum(['one_time', 'recurring']),
});

type InitiatePaymentRequest = z.infer<typeof initiatePaymentSchema>;

interface PaymentResponse {
  status(code: number): unknown;
}

@Controller('billing')
export class BillingPaymentsController {
  constructor(private readonly payments: PaymentInitiationService) {}

  @Post('payments')
  @Authenticate()
  @Can(BillingPolicy, 'manageOwn')
  async create(
    @CurrentUser() user: User,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body({ schema: initiatePaymentSchema }) body: InitiatePaymentRequest,
    @Res({ passthrough: true }) response: PaymentResponse,
  ) {
    const result = await this.payments.createPayment(
      user.id,
      body.variant,
      idempotencyKey,
    );
    if (result.status === 'failed') {
      response.status(422);
    } else if (
      result.status === 'unknown' ||
      (result.status === 'pending' && result.paymentUrl === null)
    ) {
      response.status(202);
    } else if (result.replayed || result.status !== 'pending') {
      response.status(200);
    } else {
      response.status(201);
    }
    return result;
  }
}
