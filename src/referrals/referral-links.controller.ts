import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { User } from '../users/user.js';
import { ReferralPolicy } from './referral.policy.js';
import { ReferralLinkService } from './referral-links.service.js';
import {
  referralAttachSchema,
  type ReferralAttachRequest,
} from './referral.schemas.js';

@Controller('referrals')
export class ReferralLinksController {
  constructor(private readonly links: ReferralLinkService) {}

  @Post('links')
  @HttpCode(HttpStatus.OK)
  @Authenticate()
  @Can(ReferralPolicy, 'manageOwn')
  issue(@CurrentUser() user: User) {
    return this.links.issue(user.id);
  }

  @Get('links/:token')
  @Public()
  async resolve(@Param('token') token: string) {
    return { valid: await this.links.resolve(token) };
  }

  @Post('attach')
  @HttpCode(HttpStatus.OK)
  @Authenticate()
  @Can(ReferralPolicy, 'manageOwn')
  async attach(
    @CurrentUser() user: User,
    @Body({ schema: referralAttachSchema }) body: ReferralAttachRequest,
  ) {
    return this.links.attach(user.id, body.token);
  }
}
