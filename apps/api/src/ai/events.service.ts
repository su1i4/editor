import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { EVENTS_CHANNEL, type ServerEvent } from '@editor/schema';
import type { Response } from 'express';
import pg from 'pg';
import { DataSource } from 'typeorm';
import { config } from '../config.js';

type Listener = { res: Response; userId: string; workspaces: Set<string>; close: NodeJS.Timeout };

const PING_MS = 20_000;
/** Поток живёт недолго и открывается заново: так отозванный вход и смена участников доходят и сюда. */
const LIFE_MS = 10 * 60_000;
const PER_USER = 20;

/**
 * SSE: ход задач. О переменах сообщает сама база, поэтому не важно, какой воркер или какая копия api их сделала.
 * Поток можно потерять без последствий: сайт тогда снова спрашивает раз в две секунды.
 */
@Injectable()
export class EventsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Events');
  private readonly listeners = new Set<Listener>();
  private client: pg.Client | null = null;
  private ping: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly db: DataSource) {}

  onApplicationBootstrap(): void {
    void this.connect();
    this.ping = setInterval(() => { for (const l of this.listeners) l.res.write(': \n\n'); }, PING_MS);
    this.ping.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearInterval(this.ping);
    for (const l of [...this.listeners]) l.res.end();
    await this.client?.end().catch(() => {});
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({ connectionString: config.DATABASE_URL, keepAlive: true });
    let lost = false;
    const again = (e?: Error) => {
      if (lost) return;
      lost = true;
      this.client = null;
      if (this.stopped) return;
      this.log.warn(`Связь с базой прервалась, пробую снова: ${e?.message ?? ''}`);
      client.end().catch(() => {});
      // Что прошло мимо, неизвестно: закрываем потоки, и сайты перечитают всё сами.
      for (const l of [...this.listeners]) l.res.end();
      setTimeout(() => void this.connect(), 2000).unref();
    };
    client.on('error', again);
    client.on('end', () => again());
    client.on('notification', (n) => this.tell(n.payload ?? ''));
    try {
      await client.connect();
      await client.query(`LISTEN ${EVENTS_CHANNEL}`);
      this.client = client;
    } catch (e) {
      again(e as Error);
    }
  }

  private tell(payload: string): void {
    const e = JSON.parse(payload) as ServerEvent;
    // Просьбы к помощнику видит только тот, кто их задал.
    for (const l of this.listeners) if (l.workspaces.has(e.workspaceId) && (e.type === 'job.progress' || e.userId === l.userId)) l.res.write(`data: ${payload}\n\n`);
  }

  async open(userId: string, res: Response): Promise<void> {
    const rows: { workspace_id: string }[] = await this.db.query('SELECT workspace_id FROM workspace_members WHERE user_id = $1', [userId]);
    // no-transform: прокси и Next иначе копят ответ, чтобы его сжать.
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    if (this.stopped || !this.client) return void res.end();
    const mine = [...this.listeners].filter((l) => l.userId === userId);
    if (mine.length >= PER_USER) mine[0]!.res.end();
    const l: Listener = { res, userId, workspaces: new Set(rows.map((r) => r.workspace_id)), close: setTimeout(() => res.end(), LIFE_MS) };
    this.listeners.add(l);
    res.on('close', () => { clearTimeout(l.close); this.listeners.delete(l); });
    // Первая строка сразу: сайт понимает, что поток жив, и перестаёт спрашивать.
    res.write('retry: 3000\nevent: ready\ndata: {}\n\n');
  }
}
