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
import { AccountDeletionService } from './account-deletion.service.js';
import { AuthRateLimitGuard } from './auth-rate-limit.guard.js';
import { UserPolicy } from './user.policy.js';

@Public()
@UseGuards(AuthRateLimitGuard)
@Controller('auth/magic-link')
export class MagicLinkController {
  constructor(private readonly magicLinkService: MagicLinkService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async request(@Body({ schema: magicLinkRequestSchema }) body: MagicLinkRequest) {
    await this.magicLinkService.create(
      body.email,
      body.redirectTo ? { redirectTo: body.redirectTo } : undefined,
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
  constructor(private readonly oidcService: OidcService) {}

  @Get(':provider/login')
  @Redirect()
  login(
    @Param('provider') provider: string,
    @Query('redirectTo') redirectTo?: string,
    @Query('link') link?: string,
  ) {
    return this.oidcService.start(provider, {
      redirectTo,
      link: link === 'true',
    });
  }

  @Get(':provider/callback')
  @Redirect()
  callback(
    @Param('provider') provider: string,
    @Query() query: Record<string, string>,
  ) {
    return this.oidcService.finish(provider, query);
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
