import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Auth, SignedIn } from '../access/access.decorators.js';
import type { AuthContext } from '../common/request.js';
import { EventsService } from './events.service.js';

@Controller()
export class EventsController {
  constructor(private readonly events: EventsService) {}

  /** Ход задач всех пространств человека. Чужие события сюда не попадают. */
  @Get('events') @SignedIn()
  open(@Auth() { user }: AuthContext, @Res() res: Response) {
    return this.events.open(user.id, res);
  }
}
