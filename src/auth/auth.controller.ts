import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Redirect,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  Authenticate,
  CurrentUser,
  MagicLinkService,
  OidcService,
  Public,
  SignInService,
} from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  magicLinkCodeSchema,
  magicLinkConsumeSchema,
  magicLinkRequestSchema,
  type MagicLinkCodeRequest,
  type MagicLinkConsumeRequest,
  type MagicLinkRequest,
} from './auth.schemas.js';
import type { User } from '../users/user.js';
import { PendingReferralService } from '../referrals/pending-referral.service.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';
import { runWithOidcReferralState } from './oidc-referral.context.js';
import { UserPolicy } from './user.policy.js';

@Public()
@UseGuards(AuthRateLimitGuard)
@Controller('auth/magic-link')
export class MagicLinkController {
  constructor(
    private readonly magicLinkService: MagicLinkService,
    private readonly pendingReferrals: PendingReferralService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async request(@Body({ schema: magicLinkRequestSchema }) body: MagicLinkRequest) {
    await this.magicLinkService.create(
      body.email,
      body.redirectTo ? { redirectTo: body.redirectTo } : undefined,
    );
    await this.pendingReferrals.rememberForEmail(
      body.email,
      body.referralToken,
    );
    return null;
  }

  @Post('consume')
  @HttpCode(HttpStatus.OK)
  async consume(
    @Body({ schema: magicLinkConsumeSchema }) body: MagicLinkConsumeRequest,
  ) {
    const result = await this.magicLinkService.consume(body.token);
    if (!result) {
      throw new UnauthorizedException('Invalid or expired link');
    }
    return {
      redirectTo: result.redirectTo ?? '/',
      mfaRequired: result.session.mfa === 'pending',
    };
  }

  @Post('code')
  @HttpCode(HttpStatus.OK)
  async code(@Body({ schema: magicLinkCodeSchema }) body: MagicLinkCodeRequest) {
    const result = await this.magicLinkService.consumeCode(body.email, body.code);
    if (!result) {
      throw new UnauthorizedException('Invalid or expired code');
    }
    return {
      redirectTo: result.redirectTo ?? '/',
      mfaRequired: result.session.mfa === 'pending',
    };
  }
}

@Public()
@UseGuards(AuthRateLimitGuard)
@Controller('auth/oidc')
export class OidcController {
  constructor(
    private readonly oidcService: OidcService,
    private readonly pendingReferrals: PendingReferralService,
  ) {}

  @Get(':provider/login')
  @Redirect()
  async login(
    @Param('provider') provider: string,
    @Query('redirectTo') redirectTo?: string,
    @Query('link') link?: string,
    @Query('referralToken') referralToken?: string,
  ) {
    const linking = link === 'true';
    const result = await this.oidcService.start(provider, {
      redirectTo,
      link: linking,
    });
    const token = referralToken?.trim();
    if (!linking && token && token.length <= 256) {
      const state = new URL(result.url).searchParams.get('state');
      if (state) {
        await this.pendingReferrals.rememberForOidc(state, token);
      }
    }
    return result;
  }

  @Get(':provider/callback')
  @Redirect()
  callback(
    @Param('provider') provider: string,
    @Query() query: Record<string, string>,
  ) {
    return runWithOidcReferralState(query.state, () =>
      this.oidcService.finish(provider, query),
    );
  }
}

@Public()
@UseGuards(AuthRateLimitGuard)
@Controller('auth')
export class AuthController {
  constructor(private readonly signInService: SignInService) {}

  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  async signOut(): Promise<void> {
    if (!(await this.signInService.signOut())) {
      throw new UnauthorizedException('No active session');
    }
  }
}

@UseGuards(AuthRateLimitGuard)
@Controller('auth')
export class MeController {
  constructor(private readonly accountDeletion: AccountDeletionService) {}

  @Get('me')
  @Authenticate()
  @Can(UserPolicy, 'readSelf')
  me(@CurrentUser() user: User) {
    return {
      id: user.id,
      verifiedLoginEmail: user.verifiedLoginEmail,
      status: user.status,
    };
  }

  @Delete('account')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Authenticate()
  @Can(UserPolicy, 'readSelf')
  async deleteAccount(@CurrentUser() user: User): Promise<void> {
    await this.accountDeletion.deleteAccount(user.id);
  }
}
