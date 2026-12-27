import { Controller, Delete, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  changePasswordSchema, forgotSchema, loginSchema, registerSchema, resetSchema, tokenSchema, updateMeSchema,
} from '@editor/schema';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import type { z } from 'zod';
import { Auth, Public, SignedIn } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import { config } from '../config.js';
import { UserEntity } from '../db/entities.js';
import { AuthService, toMe } from './auth.service.js';

const Strict = () => Throttle({ default: { limit: config.AUTH_LIMIT_PER_MINUTE, ttl: 60_000 } });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register') @Public() @Strict()
  async register(@Input(registerSchema) body: z.output<typeof registerSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.auth.register(body);
    await this.auth.openSession(req, res, user.id);
    return toMe(user);
  }

  @Post('login') @Public() @Strict() @HttpCode(200)
  async login(@Input(loginSchema) body: z.output<typeof loginSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.auth.login(body.email, body.password);
    await this.auth.openSession(req, res, user.id);
    return toMe(user);
  }

  @Post('refresh') @Public() @HttpCode(204)
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.auth.refresh(req, res);
  }

  @Post('logout') @Public() @HttpCode(204)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.auth.logout(req, res);
  }

  @Post('verify') @Public() @Strict() @HttpCode(204)
  verify(@Input(tokenSchema) body: z.output<typeof tokenSchema>) {
    return this.auth.verifyEmail(body.token);
  }

  @Post('verify/resend') @SignedIn() @Strict() @HttpCode(204)
  resend(@Auth() auth: AuthContext) {
    return this.auth.resendVerification(auth.user);
  }

  @Post('forgot') @Public() @Strict() @HttpCode(204)
  forgot(@Input(forgotSchema) body: z.output<typeof forgotSchema>) {
    this.auth.forgot(body.email);
  }

  @Post('reset') @Public() @Strict() @HttpCode(204)
  reset(@Input(resetSchema) body: z.output<typeof resetSchema>) {
    return this.auth.reset(body.token, body.password);
  }
}

@Controller('me')
@SignedIn()
export class MeController {
  constructor(
    private readonly auth: AuthService,
    private readonly db: DataSource,
  ) {}

  @Get()
  me(@Auth() auth: AuthContext) {
    return toMe(auth.user);
  }

  @Patch()
  async update(@Auth() { user }: AuthContext, @Input(updateMeSchema) body: z.output<typeof updateMeSchema>) {
    if (Object.keys(body).length) await this.db.getRepository(UserEntity).update({ id: user.id }, body);
    return toMe(Object.assign(user, body));
  }

  @Post('password') @Strict() @HttpCode(204)
  password(@Auth() auth: AuthContext, @Input(changePasswordSchema) body: z.output<typeof changePasswordSchema>) {
    return this.auth.changePassword(auth, body.current, body.next);
  }

  @Get('sessions')
  sessions(@Auth() auth: AuthContext) {
    return this.auth.listSessions(auth);
  }

  @Delete('sessions/:sessionId') @HttpCode(204)
  revoke(@Auth() { user }: AuthContext, @Id('sessionId') id: string) {
    return this.auth.revokeSession(user.id, id);
  }
}
