import { EMBED_QUEUE, VECTOR_SIZE } from '@editor/schema';
import { Queue, QueueEvents } from 'bullmq';

/** Вектор запроса считает worker-ai. Не ответил за секунду: ищем только по словам. */
export class Embedder {
  private queue: Queue | null = null;
  private events: QueueEvents | null = null;
  /** ready: работает ли сейчас поиск по смыслу. По имени соединения в Redis это не узнать: библиотека для Python пишет его иначе. */
  constructor(private readonly url: string, private readonly ready: () => Promise<boolean>, private readonly waitMs = 1000) {}

  async query(text: string): Promise<number[] | null> {
    try {
      // Пока сервиса нет, вопросы копить незачем.
      if (!(await this.ready())) return null;
      this.queue ??= new Queue(EMBED_QUEUE, { connection: { url: this.url, enableOfflineQueue: false, maxRetriesPerRequest: 1 }, defaultJobOptions: { removeOnComplete: { age: 60 }, removeOnFail: true } });
      this.queue.on('error', () => {});
      if (!this.events) { this.events = new QueueEvents(EMBED_QUEUE, { connection: { url: this.url, maxRetriesPerRequest: null } }); this.events.on('error', () => {}); }
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('Redis молчит')), this.waitMs); });
      await Promise.race([Promise.all([this.queue.waitUntilReady(), this.events.waitUntilReady()]), late]).finally(() => clearTimeout(timer));
      const job = await this.queue.add('query', { text: text.slice(0, 500) });
      const out: unknown = await job.waitUntilFinished(this.events, this.waitMs).catch((e: unknown) => { void job.remove().catch(() => {}); throw e; });
      const v = (typeof out === 'string' ? JSON.parse(out) : out) as number[];
      return Array.isArray(v) && v.length === VECTOR_SIZE ? v : null;
    } catch {
      return null;
    }
  }
  async close(): Promise<void> { await Promise.allSettled([this.queue?.close(), this.events?.close()]); }
}
