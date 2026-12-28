import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AGENT_QUEUE, DESCRIBE_QUEUE, MEDIA_QUEUE, RENDER_QUEUE, SHOTS_QUEUE, SPEECH_QUEUE, type MediaJob, type RenderJob, type RunJob, type SpeechJob } from '@editor/schema';
import { assetPrefix, Storage, storageConfigFrom } from '@editor/storage';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { config } from '../config.js';

@Injectable()
export class StorageService extends Storage {
  constructor() {
    super(storageConfigFrom(process.env));
  }
  prefix(workspaceId: string, assetId: string): string {
    return assetPrefix(workspaceId, assetId);
  }
}

const RECONCILE_MS = 60_000;

/** Правда о задачах хранится в базе. Redis только раздаёт их, и его потеря ничего не ломает. */
abstract class JobQueue<T extends object> implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log: Logger;
  private readonly queue: Queue;
  private timer: NodeJS.Timeout | undefined;
  private lastError = '';

  constructor(protected readonly db: DataSource, private readonly name: string, attempts: number) {
    this.log = new Logger(`Queue ${name}`);
    this.queue = new Queue(name, {
      connection: { url: config.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
      defaultJobOptions: { attempts, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: true, removeOnFail: true },
    });
    this.queue.on('error', (e) => {
      if (e.message !== this.lastError) this.log.error(`Redis: ${(this.lastError = e.message)}`);
    });
  }

  protected abstract payload(id: string): T;
  /** Какие задачи по базе открыты, но давно не двигались. */
  protected abstract stuck(): Promise<{ id: string }[]>;

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.reconcile().catch((e: unknown) => this.log.error('Сверка очереди не прошла', String(e)));
    }, RECONCILE_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.queue.close().catch(() => {});
  }

  protected jobId(id: string): string { return id; }

  /** Сбой Redis не ошибка для пользователя: задачу подберёт сверка. */
  async add(id: string): Promise<void> {
    try {
      await this.queue.add(this.name, this.payload(id), { jobId: this.jobId(id) });
    } catch (e) {
      this.log.warn(`Задача ${id} ждёт сверки: ${String(e)}`);
    }
  }

  /** Возвращает в Redis то, что он потерял. Если задача там есть, повторное добавление ничего не делает. */
  async reconcile(): Promise<number> {
    const rows = await this.stuck();
    for (const { id } of rows) await this.add(id);
    return rows.length;
  }
}

const STUCK = `(status = 'queued' AND updated_at < now() - interval '1 minute') OR (status = 'running' AND updated_at < now() - interval '5 minutes')`;

@Injectable()
export class MediaQueue extends JobQueue<MediaJob> {
  constructor(db: DataSource) { super(db, MEDIA_QUEUE, 3); }
  protected payload(jobId: string) { return { jobId }; }
  protected stuck() { return this.db.query(`SELECT id FROM jobs WHERE type = 'media' AND (${STUCK}) ORDER BY created_at LIMIT 500`); }
}

@Injectable()
export class RenderQueue extends JobQueue<RenderJob> {
  constructor(db: DataSource) { super(db, RENDER_QUEUE, 2); }
  protected payload(exportId: string) { return { exportId }; }
  protected stuck() { return this.db.query(`SELECT id FROM exports WHERE runner = 'server' AND (${STUCK}) ORDER BY created_at LIMIT 500`); }
}

@Injectable()
export class SpeechQueue extends JobQueue<SpeechJob> {
  constructor(db: DataSource) { super(db, SPEECH_QUEUE, 2); }
  protected payload(jobId: string) { return { jobId }; }
  protected stuck() { return this.db.query(`SELECT id FROM jobs WHERE type = 'speech' AND (${STUCK}) ORDER BY created_at LIMIT 500`); }
}

@Injectable()
export class ShotsQueue extends JobQueue<SpeechJob> {
  constructor(db: DataSource) { super(db, SHOTS_QUEUE, 2); }
  protected payload(jobId: string) { return { jobId }; }
  protected stuck() { return this.db.query(`SELECT id FROM jobs WHERE type = 'shots' AND (${STUCK}) ORDER BY created_at LIMIT 500`); }
}

@Injectable()
export class DescribeQueue extends JobQueue<SpeechJob> {
  constructor(db: DataSource) { super(db, DESCRIBE_QUEUE, 3); }
  protected payload(jobId: string) { return { jobId }; }
  protected stuck() { return this.db.query(`SELECT id FROM jobs WHERE type = 'describe' AND (${STUCK}) ORDER BY created_at LIMIT 500`); }
}

@Injectable()
export class AgentQueue extends JobQueue<RunJob> {
  constructor(db: DataSource) { super(db, AGENT_QUEUE, 3); }
  protected payload(runId: string) { return { runId }; }
  /** Просьба встаёт в очередь много раз: после вопроса, после расшифровки. Двойную доставку отсекает база. */
  protected override jobId(id: string) { return `${id}-${Date.now()}`; }
  protected stuck() { return this.db.query(`SELECT id FROM ai_runs WHERE (status = 'queued' AND updated_at < now() - interval '20 seconds') OR (status = 'running' AND updated_at < now() - interval '1 minute') ORDER BY created_at LIMIT 500`); }
}
