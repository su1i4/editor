import { Controller, Get } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { DataSource } from 'typeorm';
import { Public } from './access/access.decorators.js';

@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(private readonly db: DataSource) {}

  @Get('live')
  live() {
    return { ok: true };
  }

  @Get('ready')
  async ready() {
    await this.db.query('SELECT 1');
    return { ok: true };
  }
}
