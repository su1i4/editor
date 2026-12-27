import { checkInvariants, documentSchema, savedDocumentSchema, type ProjectDoc } from '@editor/schema';
import { apply, CommandError, COMMANDS, diff, execute, invert, type Change, type Command } from '@editor/timeline';
import type { z } from 'zod';
import { api, ApiError } from '@/shared/api/client';
import { abandonedDrafts, DraftSlot, type CommandOp, type Op } from './draft';

export type Loaded = z.output<typeof documentSchema>;
export type SaveState = 'saved' | 'saving' | 'offline';
/** label: подпись пачки, например «ИИ: убрал паузы, 14». У одиночной команды её название. */
export type HistoryEntry = { id: number; command: string; label?: string; changes: Change[] };
/** Одна команда пачки. seed можно задать, тогда новые id известны заранее. */
export type BatchOp = { command: Command; args: unknown; seed?: string };
export const op = <A extends z.ZodType>(command: Command<A>, args: z.input<A>, seed?: string): BatchOp => ({ command: command as unknown as Command, args, ...(seed ? { seed } : {}) });
type Pending = { op: Op; saved?: Promise<void>; resolve: () => void; reject: (e: unknown) => void };

/** Первая правка уходит почти сразу, следующие собираются в пачки: каждое сохранение хранит весь документ. */
const SAVE_EVERY_MS = 1500;
const DRAFT_EVERY_MS = 250;
const HISTORY_LIMIT = 1000;

/** Такие отказы проходят сами или после входа. Правки при этом лежат на диске, терять их нельзя. */
const TEMPORARY = new Set<string>(['NETWORK', 'RATE_LIMITED', 'INTERNAL', 'STORAGE_UNAVAILABLE', 'UNAUTHORIZED']);

/** Клипы и файлы не меняются на месте: их текст помним, при сохранении заново пишем только правленое. */
const written = new WeakMap<object, string>();
const FLAT_DEPTH = 5;
function* textOf(value: unknown, depth = 0): Generator<string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) { yield JSON.stringify(value) ?? 'null'; return; }
  if (depth >= FLAT_DEPTH) {
    let s = written.get(value);
    if (s === undefined) written.set(value, (s = JSON.stringify(value)));
    yield s;
    return;
  }
  let first = true;
  yield '{';
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    yield `${first ? '' : ','}${JSON.stringify(k)}:`;
    yield* textOf(v, depth + 1);
    first = false;
  }
  yield '}';
}
/** Тело запроса частями: на 3000 клипов JSON.stringify и копия строки держали бы страницу 130 мс. */
export const jsonBlob = (value: unknown) => new Blob([...textOf(value)], { type: 'application/json' });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function replay(doc: ProjectDoc, op: Op): ProjectDoc {
  if (op.kind === 'patch') {
    const next = apply(doc, op.changes);
    // Отмену считали для другого документа: чужая правка могла занять это место.
    if (checkInvariants(next).length) throw new CommandError('BLOCKED');
    return next;
  }
  if (op.kind === 'batch') return op.ops.reduce(replay, doc);
  const command = COMMANDS.get(op.id);
  if (!command) throw new CommandError('NOT_FOUND');
  return execute(doc, command, op.args, op.seed);
}

/**
 * Документ проекта в этой вкладке: правки, отмена, сохранение.
 * Правка видна сразу, через четверть секунды лежит на диске, через полторы на сервере.
 * Если проект изменил кто-то другой, берём его версию и повторяем свои правки поверх.
 */
export class DocumentStore {
  private doc: ProjectDoc;
  private pending: Pending[] = [];
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private listeners = new Set<() => void>();
  private state: SaveState = 'saved';
  private running = false;
  private lastSave = 0;
  private sending: { saveId: string; count: number } | null = null;
  /** Документ меняли не только мы: отмену надо проверять на целостность. */
  private mixed = false;
  private nextId = 1;
  private readonly slot: DraftSlot;
  private draftTimer: ReturnType<typeof setTimeout> | undefined;
  onProblem?: (e: unknown) => void;

  constructor(readonly projectId: string, private base: Loaded, readonly readOnly: boolean) {
    this.doc = base.document;
    this.slot = new DraftSlot(projectId);
  }

  // ---------- чтение ----------

  get document(): ProjectDoc { return this.doc; }
  get saveState(): SaveState { return this.state; }
  get busy(): boolean { return this.pending.length > 0; }
  get version(): number { return this.base.version; }
  /** Ждёт, пока всё сделанное до этого момента окажется на сервере. */
  async settled(): Promise<void> {
    await this.pending.at(-1)?.saved;
  }
  get past(): readonly HistoryEntry[] { return this.undoStack; }
  get future(): readonly HistoryEntry[] { return this.redoStack; }
  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  getDocument = () => this.doc;
  getSaveState = () => this.state;
  getPast = () => this.undoStack;
  getFuture = () => this.redoStack;
  private emit() {
    for (const f of this.listeners) f();
  }

  // ---------- правки ----------

  /** Обещание выполняется, когда правка сохранена на сервере. Отказ команды бросает CommandError сразу. */
  run<A extends z.ZodType>(command: Command<A>, args: z.input<A>, o: { history?: boolean } = {}): Promise<void> {
    if (this.readOnly) throw new CommandError('READ_ONLY');
    const seed = crypto.randomUUID();
    const next = execute(this.doc, command, args, seed);
    if (next === this.doc) return Promise.resolve();
    if (o.history !== false) {
      this.undoStack = [...this.undoStack.slice(-HISTORY_LIMIT + 1), { id: this.nextId++, command: command.id, changes: diff(this.doc, next) }];
      this.redoStack = [];
    }
    return this.commit(next, { kind: 'command', id: command.id, args, seed });
  }

  /**
   * Пачка команд: один шаг отмены с подписью, всё или ничего. Отказ любой команды бросает CommandError, документ не меняется.
   * После обрыва сети и при чужих правках пачка тоже повторяется целиком.
   */
  runBatch(list: readonly BatchOp[], label: string): Promise<void> {
    if (this.readOnly) throw new CommandError('READ_ONLY');
    const ops: CommandOp[] = [];
    let next = this.doc;
    for (const { command, args, seed = crypto.randomUUID() } of list) {
      const made = execute(next, command, args, seed);
      if (made === next) continue;
      ops.push({ kind: 'command', id: command.id, args, seed });
      next = made;
    }
    if (!ops.length) return Promise.resolve();
    this.undoStack = [...this.undoStack.slice(-HISTORY_LIMIT + 1), { id: this.nextId++, command: ops[0]!.id, label, changes: diff(this.doc, next) }];
    this.redoStack = [];
    return this.commit(next, ops.length === 1 ? ops[0]! : { kind: 'batch', ops, label });
  }

  undo(): boolean { return this.travel('undo'); }
  redo(): boolean { return this.travel('redo'); }

  private travel(way: 'undo' | 'redo'): boolean {
    const [from, to] = way === 'undo' ? [this.undoStack, this.redoStack] : [this.redoStack, this.undoStack];
    const entry = from.at(-1);
    if (!entry || this.readOnly) return false;
    const changes = way === 'undo' ? invert(entry.changes) : entry.changes;
    const next = apply(this.doc, changes);
    const broken = this.mixed && checkInvariants(next).length > 0;
    const rest = from.slice(0, -1);
    const other = broken ? to : [...to, entry];
    [this.undoStack, this.redoStack] = way === 'undo' ? [rest, other] : [other, rest];
    if (broken) {
      this.emit();
      throw new CommandError('BLOCKED');
    }
    this.commit(next, { kind: 'patch', changes }).catch(() => {});
    return true;
  }

  private commit(next: ProjectDoc, op: Op): Promise<void> {
    this.doc = next;
    const saved = new Promise<void>((resolve, reject) => this.pending.push({ op, resolve, reject }));
    this.pending.at(-1)!.saved = saved;
    saved.catch(() => {}); // об ошибке сообщает onProblem, а ждать сохранения вызывающий не обязан
    this.state = this.state === 'offline' ? 'offline' : 'saving';
    this.emit();
    this.touchDraft();
    if (!this.running) void this.drain();
    return saved;
  }

  // ---------- диск ----------

  private touchDraft() {
    this.draftTimer ??= setTimeout(() => {
      this.draftTimer = undefined;
      void this.writeDraft();
    }, DRAFT_EVERY_MS);
  }
  private writeDraft() {
    if (!this.pending.length) return this.slot.clear();
    return this.slot.write({
      projectId: this.projectId, ops: this.pending.map((p) => p.op),
      saveId: this.sending?.saveId ?? null, sent: this.sending?.count ?? 0,
    });
  }
  /** Возвращает работу вкладки, которая упала. Число: сколько правок восстановлено. */
  async recover(): Promise<number> {
    if (this.readOnly) return 0;
    let restored = 0;
    for (const { draft, discard } of await abandonedDrafts(this.projectId)) {
      const landed = draft.saveId !== null && draft.saveId === this.base.saveId;
      for (const op of landed ? draft.ops.slice(draft.sent) : draft.ops) {
        try {
          const next = replay(this.doc, op);
          if (next === this.doc) continue;
          void this.commit(next, op);
          restored++;
        } catch {
          // правка больше не подходит к документу
        }
      }
      await this.writeDraft();
      await discard();
    }
    return restored;
  }

  // ---------- сервер ----------

  private async drain(): Promise<void> {
    this.running = true;
    let failures = 0;
    while (this.pending.length) {
      await wait(Math.max(200, this.lastSave + SAVE_EVERY_MS - Date.now()));
      const document = this.doc;
      this.sending ??= { saveId: crypto.randomUUID(), count: 0 };
      this.sending.count = this.pending.length;
      const { saveId, count } = this.sending;
      await this.writeDraft();
      try {
        const { version } = await api(`/projects/${this.projectId}/document`, {
          method: 'PUT', body: jsonBlob({ baseVersion: this.base.version, saveId, document }), schema: savedDocumentSchema,
        });
        this.landed({ version, saveId, document }, count);
        failures = 0;
      } catch (e) {
        const code = e instanceof ApiError ? e.code : null;
        if (code === 'VERSION_CONFLICT') {
          await this.rebase(saveId, count).catch(() => wait(1000));
        } else if (code && TEMPORARY.has(code)) {
          this.setState('offline');
          await wait(Math.min(15_000, 1000 * 2 ** failures++));
          // Дошло ли сохранение, неизвестно. Новая метка нужна, если к пачке добавились правки.
          await this.rebase(saveId, count).catch(() => {});
        } else {
          this.giveUp(e);
        }
      }
    }
    this.running = false;
    this.setState('saved');
    await this.writeDraft();
  }

  private landed(base: Loaded, count: number) {
    this.base = base;
    this.sending = null;
    this.lastSave = Date.now();
    this.pending.splice(0, count).forEach((p) => p.resolve());
    this.setState(this.pending.length ? 'saving' : 'saved');
    this.touchDraft();
  }

  private async rebase(saveId: string, count: number) {
    const fresh = await api(`/projects/${this.projectId}/document`, { schema: documentSchema });
    if (fresh.saveId === saveId) return this.landed(fresh, count);
    if (fresh.version === this.base.version) return;
    this.base = fresh;
    this.sending = null;
    this.mixed = true;
    let doc = fresh.document;
    this.pending = this.pending.filter((p) => {
      try {
        doc = replay(doc, p.op);
        return true;
      } catch (e) {
        p.reject(e);
        this.onProblem?.(e);
        return false;
      }
    });
    this.doc = doc;
    this.emit();
  }

  /** Сервер отказал насовсем: например, отобрали права. Возвращаемся к тому, что сохранено. */
  private giveUp(e: unknown) {
    this.doc = this.base.document;
    this.sending = null;
    this.undoStack = [];
    this.redoStack = [];
    this.pending.splice(0).forEach((p) => p.reject(e));
    this.emit();
    this.onProblem?.(e);
  }

  private setState(s: SaveState) {
    if (s === this.state) return;
    this.state = s;
    this.emit();
  }

  close(): void {
    clearTimeout(this.draftTimer);
    void this.writeDraft();
    this.slot.close();
  }
}
