import {
  clipTimeOf, colorFix, frameDuration, frameToTick, tickToFrame, usedTicks, type Asset, type Graphic, type Item, type Lut, type Shape, type TextBlock, type MediaRef, type ProjectDoc, type Sequence, type Tick, type Track,
} from '@editor/schema';
import { compileSequence, FontBook, type FontBytes, fontsOf, type Luts, NEUTRAL_COLOR, Player, type ScopeKind, type ViewMode, type PreviewStats, type Scene, type SourceSpec } from '@editor/engine';
import {
  addAdjustment, addEffect, closeGaps, CommandError, keyTimes, editPoints, enableItems, endOf, execute, expand, linkItems, pasteItems, placeClips, planEdit, putMarker,
  addCaption, addGraphic, addTrack, addTransition, type Cut, cutsOf, freezeFrame, lacksHandles, nearestCut, removeTransitions,
  removeItems, removeRange, replaceClip, sequenceEnd, sourceAt, splitItems, trimItems, unlinkItems, moveItems, type Command,
} from '@editor/timeline';
import type { z } from 'zod';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { BatchOp, DocumentStore } from '@/entities/document';
import { isSound, transitionPrefs } from './prefs';
import { Rides } from './rides';
import { wakeOnGesture } from './wake';

export const TOOLS = ['select', 'forward', 'ripple', 'roll', 'rate', 'razor', 'slip', 'slide'] as const;
export type Tool = (typeof TOOLS)[number];
/** Что показано в левой верхней панели рядом с Program. */
export const SIDES = ['assistant', 'source', 'props', 'titles', 'text', 'captions', 'effects', 'color', 'mixer', 'scopes', 'checks'] as const;
export type Vision = { kind: 'mask' | 'points' | 'faces' | 'person' | 'camera'; itemId: string; maskId?: string; done: number; total: number; stop: () => void; live?: { t: Tick; plane?: readonly number[]; spots?: number[] } };
export type Side = (typeof SIDES)[number];
export type Panel = 'library' | 'source' | 'program' | 'timeline';
export type Marks = { in: Tick | null; out: Tick | null };
export type Notice = { id: number; kind: 'error' | 'info'; key: string; values?: Record<string, string | number> };

export type EditorState = {
  sequenceId: string;
  selection: ReadonlySet<string>;
  /** Пробел на дорожке, выбранный щелчком. */
  gap: { trackId: string; at: Tick } | null;
  tool: Tool;
  snapping: boolean;
  /** Документ во время перетаскивания: ещё не сохранён и может отмениться. */
  draft: ProjectDoc | null;
  hint: { text: string; at: Tick } | null;
  marks: Record<string, Marks>;
  source: string | null;
  sourceMarks: Record<string, Marks>;
  /** TL-03: куда ложатся картинка и звук источника. null: не вставлять. */
  patch: Record<string, { video: string | null; audio: string | null }>;
  /** Выключенные дорожки: на них не действуют lift, вставка из буфера и навигация по склейкам. */
  untargeted: ReadonlySet<string>;
  /** Тиков в одном пикселе. */
  scale: number;
  scroll: Tick;
  trackSize: 'small' | 'medium' | 'large';
  focus: Panel;
  side: Side;
  scope: ScopeKind;
  /** Показ на экране: широкий охват и предупреждение (CC-06). */
  view: ViewMode;
  /** Кадр, с которым сравнивают (CC-18). split: доля ширины, занятая эталоном. */
  reference: { url: string; name: string; split: number; on: boolean } | null;
  /** Маска, ручки которой показаны на мониторе. */
  mask: string | null;
  /** Выбранный переход. Вместе с клипами он не выделяется. */
  transition: string | null;
  /** Титр, который набирают на мониторе, и выделенный кусок его текста. */
  writing: { id: string; from: number; to: number } | null;
  /** Рисуют контур пером. */
  pen: boolean | { itemId: string; effectId: string | null };
  /** Разбор ролика, который идёт сейчас: трекинг, лица, силуэт. live: где объект на последнем посчитанном кадре. */
  vision: Vision | null;
  /** Маску поправили на середине пути: предлагаем пересчитать дальше. */
  retrack: string | null;
  /** Точки трекинга на мониторе: уже найденные или те, что ещё ставят. */
  tracker: { itemId: string; id: string } | { itemId: string; placing: number; spots: { x: number; y: number }[] } | null;
  /** Растёт, когда приехал шрифт: рамки титров пересчитываются. */
  fonts: number;
  /** Кривые скорости поверх клипов. */
  speedLines: boolean;
  /** Линия громкости на звуковых клипах. */
  volumeLines: boolean;
  /** Запись с микрофона (AU-07). */
  record: { trackId: string } | null;
  maximized: Panel | null;
  loop: boolean;
  guides: boolean;
  quality: number;
  playing: { source: boolean; program: boolean };
  stats: PreviewStats | null;
  fatal: string | null;
  notice: Notice | null;
  /** Открыто поле таймкода, text: с чего его начали набирать. */
  typing: null | { which: 'source' | 'program'; text: string };
  dialog: null | { kind: 'mismatch'; mode: 'insert' | 'overwrite'; source: Tick; sequence: Tick } | { kind: 'marker'; id: string } | { kind: 'speed' } | { kind: 'gain' } | { kind: 'keys' } | { kind: 'history' } | { kind: 'export' } | { kind: 'exports' } | { kind: 'attributes' }
    /** За краем клипов не хватает материала для перехода. */
    | { kind: 'handles'; type: string; cuts: Omit<Cut, 'at'>[]; seconds: number };
};

type Clip = z.input<(typeof placeClips)['args']>['clips'][number];
const NO_MARKS: Marks = { in: null, out: null };
/** Ближе некуда: один сэмпл 48 кГц (5 тиков) занимает 10 пикселей (AU-04). */
export const MIN_SCALE = 0.5;

/** Одно открытое окно редактора: выделение, плееры и действия. Кнопки и клавиши зовут одни и те же методы. */
export class EditorSession {
  readonly ui: StoreApi<EditorState>;
  program: Player | null = null;
  source: Player | null = null;
  /** Канвас приборов отдан воркеру, панель только вставляет его к себе. */
  scopeCanvas: HTMLCanvasElement | null = null;
  /** Откуда брать таблицы цвета. Задаёт окно проекта. */
  loadLut: ((id: string) => Promise<Lut>) | null = null;
  loadFont: ((key: string) => Promise<ArrayBuffer>) | null = null;
  /** Шрифты в этом потоке: по ним считаются рамки, курсор и выделение. */
  book: FontBook | null = null;
  private readonly fonts = new Map<string, ArrayBuffer>();
  private readonly fontLoads = new Map<string, Promise<void>>();
  private readonly luts = new Map<string, Lut>();
  private readonly lutLoads = new Map<string, Promise<void>>();
  private assets = new Map<string, Asset>();
  private files: Record<string, File> = {};
  private clipboard: Item[] = [];
  private noticeId = 0;
  private unsubscribe: () => void;
  private compiled: { doc: ProjectDoc; id: string; scene: Scene } | null = null;
  readonly rides: Rides;
  /** Ширина видимой части таймлайна в пикселях. Её сообщает сам таймлайн. */
  viewport = 800;

  constructor(readonly doc: DocumentStore) {
    const sequenceId = doc.document.sequenceOrder[0]!;
    this.ui = createStore<EditorState>(() => ({
      sequenceId, selection: new Set(), gap: null, tool: 'select', snapping: true, draft: null, hint: null, marks: {}, source: null,
      sourceMarks: {}, patch: {}, untargeted: new Set(), scale: 240_000 / 40, scroll: 0, trackSize: 'medium', focus: 'timeline', side: 'source', scope: 'waveform', view: { p3: false, warn: false }, reference: null, mask: null, transition: null, writing: null, pen: false, vision: null, retrack: null, tracker: null, fonts: 0, speedLines: false, volumeLines: true, record: null,
      maximized: null, loop: false, guides: false, quality: 0, playing: { source: false, program: false }, stats: null, fatal: null, notice: null, typing: null, dialog: null,
    }));
    this.rides = new Rides(this);
    this.unsubscribe = doc.subscribe(() => this.documentChanged());
    doc.onProblem = (e) => this.report(e);
  }

  dispose(): void {
    this.rides.dispose();
    this.unsubscribe();
    this.state.vision?.stop();
    this.setReference(null);
    this.program?.dispose();
    this.source?.dispose();
    this.program = this.source = null;
  }

  // ---------- чтение ----------

  get state(): EditorState { return this.ui.getState(); }
  get sequence(): Sequence { return this.doc.document.sequences[this.state.sequenceId]!; }
  /** То, что видно на экране: с учётом незаконченного перетаскивания. */
  get shown(): Sequence { return (this.state.draft ?? this.doc.document).sequences[this.state.sequenceId]!; }
  get step(): Tick { return frameDuration(this.sequence.fps); }
  get marks(): Marks { return this.state.marks[this.state.sequenceId] ?? NO_MARKS; }
  get playhead(): Tick { return this.program?.position() ?? 0; }
  /** Плейхед на границе кадра: команды работают только с целыми кадрами. */
  get frame(): Tick { return this.snapFrame(this.playhead); }
  snapFrame = (t: Tick): Tick => Math.max(0, frameToTick(tickToFrame(t + 1, this.sequence.fps), this.sequence.fps));
  tracks(kind?: Track['kind']): Track[] {
    const s = this.sequence;
    return s.trackOrder.map((t) => s.tracks[t]!).filter((t) => !kind || t.kind === kind);
  }
  targeted(): string[] {
    return this.tracks().filter((t) => !this.state.untargeted.has(t.id)).map((t) => t.id);
  }
  patched(): { video: string | null; audio: string | null } {
    const p = this.state.patch[this.state.sequenceId];
    const pick = (kind: 'video' | 'audio') => {
      const list = this.tracks(kind);
      const chosen = p?.[kind];
      return chosen === null ? null : (list.find((t) => t.id === chosen) ?? list[0])!.id;
    };
    return { video: pick('video'), audio: pick('audio') };
  }
  selected(): Item[] {
    const { items } = this.sequence;
    return [...this.state.selection].map((i) => items[i]).filter((i) => i !== undefined);
  }
  assetOf(ref: MediaRef | undefined): Asset | undefined { return ref && this.assets.get(ref.assetId); }
  /** Откуда взять файл прямо сейчас: для проверок перед экспортом. */
  fileState(refId: string): 'ready' | 'uploading' | 'missing' {
    const asset = this.assetOf(this.doc.document.mediaRefs[refId]);
    if (!this.specs()[refId]) return 'missing';
    return !asset || asset.status === 'uploading' ? 'uploading' : 'ready';
  }
  localFile(refId: string): File | undefined { return this.files[refId]; }

  // ---------- сообщения ----------

  report = (e: unknown): void => {
    const key = e instanceof CommandError ? `reason.${e.reason}` : 'api';
    this.ui.setState({ notice: { id: ++this.noticeId, kind: 'error', key, ...(e instanceof CommandError ? {} : { values: { error: (e as { code?: string })?.code ?? 'INTERNAL' } }) } });
    if (e instanceof CommandError && e.itemId && this.sequence.items[e.itemId]) this.ui.setState({ selection: new Set([e.itemId]) });
  };
  inform(key: string, values?: Notice['values']): void {
    this.ui.setState({ notice: { id: ++this.noticeId, kind: 'info', key, values } });
  }

  /** Выполняет команду таймлайна. false: команда отказала, причина уже показана. */
  run<A extends z.ZodType>(command: Command<A>, args: Omit<z.input<A>, 'sequenceId'>): boolean {
    try {
      void this.doc.run(command, { sequenceId: this.state.sequenceId, ...args } as z.input<A>);
      return true;
    } catch (e) {
      if (!(e instanceof CommandError)) console.error(e);
      this.report(e);
      return false;
    }
  }
  /** Пачка команд одним шагом отмены: проходит целиком или не проходит вовсе. */
  batch(list: readonly BatchOp[], label: string): boolean {
    try {
      void this.doc.runBatch(list, label);
      return true;
    } catch (e) {
      if (!(e instanceof CommandError)) console.error(e);
      this.report(e);
      return false;
    }
  }
  /** Показывает результат, не меняя документ. */
  preview<A extends z.ZodType>(command: Command<A>, args: Omit<z.input<A>, 'sequenceId'>): ProjectDoc | null {
    try {
      const draft = execute(this.doc.document, command, { sequenceId: this.state.sequenceId, ...args } as z.input<A>, 'preview');
      this.ui.setState({ draft });
      return draft;
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      return null;
    }
  }

  /** «До» и «После» правки помощника: монитор и таймлайн показывают результат, документ прежний. null: снова как есть. */
  private comparing = false;
  showDraft(draft: ProjectDoc | null): void {
    this.comparing = draft !== null;
    if (draft === null && this.state.draft === null) return;
    this.ui.setState({ draft });
    if (draft) void this.ready(draft);
    const scene = draft ? this.sceneOf(draft) : this.compiled?.scene;
    if (scene) this.program?.setScene(scene);
  }

  // ---------- плееры ----------

  attach(which: 'program' | 'source', canvas: HTMLCanvasElement): () => void {
    const p = new Player(canvas, new URLSearchParams(location.search).has('copy'));
    this[which] = p;
    p.onPlaying = (v) => this.ui.setState((s) => ({ playing: { ...s.playing, [which]: v } }));
    p.onFatal = (fatal) => this.ui.setState({ fatal });
    p.onEnded = () => { if (which === 'program' && this.state.loop) void this.playLoop(); };
    if (which === 'program') {
      p.onStats = (stats) => this.ui.setState({ stats });
      this.scopeCanvas = Object.assign(document.createElement('canvas'), { className: 'size-full object-contain' });
      p.setView(this.state.view);
      p.setScopes(this.state.side === 'scopes' ? this.state.scope : null, this.scopeCanvas);
      for (const [id, lut] of this.luts) p.setLut(id, lut);
      for (const [key, bytes] of this.fonts) p.setFont(key, bytes);
    }
    p.setSources(this.specs());
    p.setQuality(this.state.quality);
    if (which === 'program') this.compile(true);
    else this.compileSource();
    const asleep = which === 'program' ? wakeOnGesture(p) : null;
    return () => {
      asleep?.();
      p.dispose();
      if (this[which] === p) this[which] = null;
    };
  }

  setAssets(assets: Asset[], files: Record<string, File>): void {
    this.assets = new Map(assets.map((a) => [a.id, a]));
    this.files = files;
    const specs = this.specs();
    this.program?.setSources(specs);
    this.source?.setSources(specs);
  }

  // ---------- таблицы цвета ----------

  /** Догружает таблицы, которые нужны документу. Обещание: всё, что нашлось, загружено. */
  ready(doc: ProjectDoc = this.doc.document): Promise<void> {
    const want = new Set(Object.values(doc.sequences).flatMap((q) => Object.values(q.items).flatMap((i) => i.effects.filter((e) => e.type === 'lut').map((e) => String(e.params.lut?.value ?? '')))));
    const sequence = doc.sequences[this.state.sequenceId];
    const fonts = sequence ? fontsOf(compileSequence(doc, sequence)) : [];
    return Promise.all([...fonts.map((key) => this.useFont(key)), ...[...want].filter((id) => id && !this.luts.has(id)).map((id) => {
      let load = this.lutLoads.get(id);
      if (!load && this.loadLut) {
        load = this.loadLut(id).then((lut) => {
          this.luts.set(id, lut);
          this.program?.setLut(id, lut);
        }).catch(() => {}).finally(() => this.lutLoads.delete(id));
        this.lutLoads.set(id, load);
      }
      return load;
    })]).then(() => {});
  }
  /** Скачивает шрифт один раз и раздаёт его плееру и рамкам. Не вышло: титр стоит запасным, в следующий раз попробуем снова. */
  private useFont(key: string): Promise<void> {
    if (this.fonts.has(key)) return Promise.resolve();
    let load = this.fontLoads.get(key);
    if (!load && this.loadFont) {
      load = this.loadFont(key).then(async (bytes) => {
        const book = await FontBook.open();
        this.fonts.set(key, bytes);
        this.book ??= book;
        this.book.add(key, bytes);
        this.program?.setFont(key, bytes);
        this.ui.setState((x) => ({ fonts: x.fonts + 1 }));
      }).catch((e: unknown) => console.warn('шрифт', key, e)).finally(() => this.fontLoads.delete(key));
      this.fontLoads.set(key, load);
    }
    return load ?? Promise.resolve();
  }
  fontBytes(): FontBytes { return Object.fromEntries(this.fonts); }
  lutTables(): Luts { return Object.fromEntries(this.luts); }

  setSide(side: Side): void {
    const was = this.state.side;
    this.ui.setState({ side });
    // Открытому микшеру нужны столбики каждой полосы, закрытому лишний счёт ни к чему.
    if ((was === 'mixer') !== (side === 'mixer') && this.compiled) this.compile(true);
    this.program?.setScopes(side === 'scopes' ? this.state.scope : null);
  }
  setScope(scope: ScopeKind): void {
    this.ui.setState({ scope });
    this.program?.setScopes(scope);
  }

  setView(view: ViewMode): void {
    this.ui.setState({ view });
    this.program?.setView(view);
  }
  setReference(next: EditorState['reference']): void {
    const old = this.state.reference;
    if (old && old.url !== next?.url && old.url.startsWith('blob:')) URL.revokeObjectURL(old.url);
    this.ui.setState({ reference: next });
  }

  specs(): Record<string, SourceSpec> {
    const out: Record<string, SourceSpec> = {};
    for (const ref of Object.values(this.doc.document.mediaRefs)) {
      const urls = this.assets.get(ref.assetId)?.urls;
      const local = this.files[ref.id];
      const color = colorFix(this.assets.get(ref.assetId)?.meta?.video, ref.interpretation.colorSpace);
      const original = local ?? urls?.mezzanine ?? urls?.original ?? null;
      if (original || urls?.proxy) out[ref.id] = { original, proxy: urls?.proxy ?? null, ...(ref.kind === 'image' ? { image: true } : {}), ...(color ? { color } : {}) };
    }
    return out;
  }

  private documentChanged(): void {
    // Правят сам документ: показывать поверх него черновик помощника уже нельзя.
    if (this.comparing) { this.comparing = false; this.ui.setState({ draft: null }); this.compiled = null; }
    void this.ready();
    const { document } = this.doc;
    const { sequenceId, selection, source } = this.state;
    if (!document.sequences[sequenceId]) this.ui.setState({ sequenceId: document.sequenceOrder[0]!, selection: new Set(), draft: null });
    const items = this.sequence.items;
    if ([...selection].some((i) => !items[i])) this.ui.setState({ selection: new Set([...selection].filter((i) => items[i])) });
    if (source && !document.mediaRefs[source]) this.ui.setState({ source: null });
    if (this.state.writing && !items[this.state.writing.id]) this.write(null);
    if (this.state.transition && !this.sequence.transitions[this.state.transition]) this.ui.setState({ transition: null });
    this.compile();
  }

  private sceneOf(doc: ProjectDoc): Scene {
    return compileSequence(doc, doc.sequences[this.state.sequenceId]!, { calm: this.state.writing?.id, mixer: this.state.side === 'mixer' });
  }
  /** Набор титра прямо на мониторе. null: закончили. */
  write(writing: EditorState['writing']): void {
    const was = this.state.writing?.id;
    this.ui.setState({ writing });
    if (was !== writing?.id) this.compile(true);
  }
  private compile(force = false): void {
    const { document } = this.doc;
    const { sequenceId } = this.state;
    const c = this.compiled;
    const same = c && c.id === sequenceId && c.doc.sequences[sequenceId] === document.sequences[sequenceId] && c.doc.mediaRefs === document.mediaRefs;
    if (c && c.doc.mediaRefs !== document.mediaRefs) this.setAssets([...this.assets.values()], this.files);
    if (same && !force) return;
    const scene = this.sceneOf(document);
    this.compiled = { doc: document, id: sequenceId, scene };
    this.program?.setScene(scene);
  }

  // ---------- свойства клипа ----------

  /** Клип, свойства которого показаны: первый выбранный с картинкой, иначе первый выбранный. */
  get inspected(): Item | null {
    const all = this.selected();
    return all.find((i) => this.sequence.tracks[i.trackId]?.kind !== 'audio') ?? all[0] ?? null;
  }
  /** Пока тянут ползунок: картинка меняется, документ нет. */
  tweak<A extends z.ZodType>(command: Command<A>, args: Omit<z.input<A>, 'sequenceId'>): void {
    const draft = this.preview(command, args);
    if (!draft) return;
    void this.ready(draft);
    this.program?.setScene(this.sceneOf(draft));
  }
  /** Отпустили ползунок. null: передумали. */
  settle<A extends z.ZodType>(command: Command<A> | null, args?: Omit<z.input<A>, 'sequenceId'>): boolean {
    const had = this.state.draft !== null;
    this.ui.setState({ draft: null });
    const ok = command !== null && this.run(command, args!);
    if (had && !ok && this.compiled) this.program?.setScene(this.compiled.scene);
    return ok;
  }
  applyEffect(type: string, ids: string[] = [...this.state.selection]): void {
    if (this.settle(addEffect, { ids, type })) this.setSide('props');
  }
  /** Титр или фигура под плейхедом: на верхней свободной дорожке, а если свободной нет, на новой. */
  addGraphic(o: { text?: TextBlock; shape?: Shape; graphic: Graphic; x?: number; y?: number; seconds?: number }): string | null {
    const at = this.frame;
    const { seconds, ...rest } = o;
    const duration = Math.round((seconds ?? 5) * 240_000);
    const busy = (t: Track) => t.locked || Object.values(this.sequence.items).some((i) => i.trackId === t.id && i.start < at + duration && endOf(i) > at);
    const list = this.tracks('video');
    // Титр обязан лечь поверх картинки, поэтому ищем место над самым верхним занятым.
    const above = list.findLastIndex((t) => busy(t)) + 1;
    let track = list[above];
    if (!track) {
      if (!this.run(addTrack, { kind: 'video' })) return null;
      track = this.tracks('video').at(-1)!;
    }
    const before = new Set(Object.keys(this.sequence.items));
    if (!this.run(addGraphic, { trackId: track.id, at, duration, ...rest })) return null;
    const made = Object.keys(this.sequence.items).find((i) => !before.has(i)) ?? null;
    if (made) this.ui.setState({ selection: new Set([made]), gap: null, transition: null, mask: null });
    this.setSide('props');
    // Первый кадр титра с появлением пустой: ставим плейхед туда, где он уже виден.
    const intro = o.graphic.anim.in?.duration;
    if (intro) this.seek(at + Math.ceil(Math.min(intro, duration - this.step) / this.step) * this.step);
    return made;
  }
  addCaption(trackId: string): void {
    const before = new Set(Object.keys(this.sequence.items));
    if (!this.run(addCaption, { trackId, at: this.frame, duration: 2 * 240_000, content: '' })) return;
    this.select(Object.keys(this.sequence.items).filter((i) => !before.has(i)));
  }
  /** Заливка, таймер и другая генерация без выбранного клипа: ставим её отдельным слоем. */
  generate(type: string): void {
    const before = this.state.selection;
    this.addAdjustment();
    const [made] = this.state.selection;
    if (made && !before.has(made)) this.applyEffect(type, [made]);
  }
  addAdjustment(): void {
    const at = this.frame;
    const free = this.tracks('video').filter((t) => !t.locked).findLast((t) => !Object.values(this.sequence.items).some((i) => i.trackId === t.id && i.start < at + 5 * 240_000 && endOf(i) > at));
    if (!free) return this.inform('noRoom');
    if (!this.run(addAdjustment, { trackId: free.id, at, duration: 5 * 240_000 })) return;
    const made = Object.values(this.sequence.items).find((i) => i.trackId === free.id && i.start === at);
    if (made) this.ui.setState({ selection: new Set([made.id]) });
    this.setSide('effects');
  }
  /**
   * Ставит переход. Без cuts: на все выделенные склейки, а если ничего не выделено, на ближайшую к плейхеду.
   * Не хватает материала за краем клипа: спрашиваем один раз и помним ответ (раздел 10.3).
   */
  applyTransition(type: string, cuts?: Omit<Cut, 'at'>[], o: { missing?: 'repeat' | 'trim'; seconds?: number } = {}): void {
    const q = this.sequence;
    const kind = isSound(type) ? 'audio' : 'video';
    let at = cuts;
    if (!at) {
      const chosen = [...this.state.selection].filter((i) => q.tracks[q.items[i]?.trackId ?? '']?.kind === kind);
      if (chosen.length) at = cutsOf(q, chosen, { open: chosen.length === 1 });
      else {
        const near = this.tracks(kind).filter((t) => !t.locked && this.targeted().includes(t.id)).map((t) => nearestCut(q, t.id, this.frame)).filter((c) => c !== null);
        at = near.sort((a, b) => Math.abs(a.at - this.frame) - Math.abs(b.at - this.frame)).slice(0, 1);
      }
    }
    if (!at.length) return this.inform('noCuts');
    const prefs = transitionPrefs();
    const seconds = o.seconds ?? prefs.seconds;
    const list = at.map(({ trackId, fromItemId, toItemId }) => ({ trackId, fromItemId, toItemId }));
    const args = { cuts: list, duration: Math.round(seconds * 240_000), align: 'center' as const };
    const missing = o.missing ?? (prefs.missing === 'ask' ? null : prefs.missing);
    if (!missing && lacksHandles(this.doc.document, this.state.sequenceId, args)) {
      this.settle(null);
      return this.ui.setState({ dialog: { kind: 'handles', type, cuts: list, seconds } });
    }
    const before = new Set(Object.keys(q.transitions));
    if (!this.settle(addTransition, { ...args, type, missing: missing ?? 'repeat' })) return;
    const made = Object.keys(this.sequence.transitions).filter((t) => !before.has(t));
    if (made.length === 1) this.selectTransition(made[0]!);
  }
  selectTransition(id: string | null): void {
    this.ui.setState({ transition: id, selection: new Set(), gap: null });
  }
  /** CL-04. Стоп-кадр под плейхедом: вставкой на две секунды или вместо остатка клипа. */
  freeze(whole = false): void {
    const at = this.frame;
    const hit = (i: Item) => i.start <= at && endOf(i) > at;
    const chosen = this.selected().filter(hit);
    const targets = new Set(this.targeted());
    const ids = (chosen.length ? chosen : Object.values(this.sequence.items).filter((i) => hit(i) && targets.has(i.trackId))).map((i) => i.id);
    if (!ids.length) return this.report(new CommandError('NOTHING'));
    this.run(freezeFrame, { ids: expand(this.sequence, ids), at, duration: whole ? null : 2 * 240_000 });
  }
  get copied(): Item | null { return this.clipboard[0] ?? null; }
  /** Прыжок к соседнему ключу выбранного клипа (CL-24). */
  jumpKey(direction: 1 | -1): void {
    const i = this.inspected;
    if (!i) return;
    const now = this.frame;
    const points = [...new Set(keyTimes(i))].map((t) => t + i.start).filter((t) => t >= i.start && t < endOf(i)).sort((a, b) => a - b);
    const to = direction > 0 ? points.find((t) => t > now) : points.findLast((t) => t < now);
    if (to !== undefined) this.seek(to);
  }

  /** Во время подрезки Program показывает кадр у края, который тянут (раздел 6.2). */
  peek(doc: ProjectDoc | null, at: Tick): void {
    if (!this.program) return;
    if (this.program.playing) void this.program.pause();
    const scene = doc ? compileSequence(doc, doc.sequences[this.state.sequenceId]!) : this.compiled!.scene;
    this.program.setScene(scene);
    void this.program.seek(at, !doc).catch(() => {});
  }

  openSequence(id: string): void {
    void this.program?.pause();
    this.ui.setState({ sequenceId: id, selection: new Set(), gap: null, draft: null, scroll: 0 });
    this.compile(true);
    this.seek(0);
  }

  openSource(refId: string): void {
    this.ui.setState({ source: refId, focus: 'source' });
    this.setSide('source');
    this.compileSource();
    void this.source?.seek(this.state.sourceMarks[refId]?.in ?? 0).catch(() => {});
    // Иначе стрелки и Home продолжали бы ходить по файлам медиатеки.
    document.querySelector<HTMLElement>('[data-panel="source"]')?.focus({ preventScroll: true });
  }

  sourceLength(refId: string | null = this.state.source): Tick {
    const ref = refId ? this.doc.document.mediaRefs[refId] : undefined;
    return ref?.duration ? Math.max(this.step, Math.floor(ref.duration / this.step) * this.step) : 5 * 240_000;
  }

  private compileSource(): void {
    const id = this.state.source;
    const ref = id ? this.doc.document.mediaRefs[id] : undefined;
    if (!ref || !this.source) return;
    const video = this.assetOf(ref)?.meta?.video;
    const span = { id: ref.id, start: 0, sourceIn: 0, duration: this.sourceLength() };
    this.source.setScene({
      width: Math.min(1920, video?.width ?? 1920), height: Math.min(1920, video?.height ?? 1080), fps: this.sequence.fps, duration: span.duration,
      layers: ref.kind === 'audio' ? [] : [{ ...span, name: ref.name, x: 0.5, y: 0.5, scale: 1, opacity: 1, volume: 0, color: NEUTRAL_COLOR }],
      audio: ref.hasAudio === false || ref.kind === 'image' ? [] : [{ ...span, gain: 1, fadeIn: 0, fadeOut: 0 }],
    });
  }

  // ---------- воспроизведение ----------

  /** Монитор, которому сейчас достаются клавиши. */
  get active(): 'source' | 'program' { return this.state.focus === 'source' && this.state.source ? 'source' : 'program'; }
  private get player(): Player | null { return this[this.active]; }
  private rate = 0;
  private held = false;

  private endOf(which: 'source' | 'program'): Tick {
    return which === 'source' ? this.sourceLength() : sequenceEnd(this.sequence);
  }

  async play(rate = 1, which = this.active): Promise<void> {
    const p = this[which];
    const other = which === 'source' ? this.program : this.source;
    if (!p) return;
    this.rate = rate;
    if (other?.playing) await other.pause();
    if (p.playing) await p.pause();
    try {
      const m = this.marks;
      const loop = which === 'program' && this.state.loop && rate > 0 && m.in !== null && m.out !== null;
      const from = loop && (p.position() >= m.out! || p.position() < m.in!) ? m.in! : undefined;
      await p.play(from, { rate, ...(loop ? { to: m.out! } : {}) });
    } catch (e) {
      console.error(e);
      this.inform('playFailed');
    }
  }
  private playLoop(): Promise<void> {
    void this.program?.seek(this.marks.in ?? 0, false);
    return this.play(1, 'program');
  }
  async stop(): Promise<void> {
    this.rate = 0;
    await Promise.all([this.program, this.source].filter((p) => p?.playing).map((p) => p!.pause()));
    // Пауза попадает между кадрами: ставим плейхед ровно на кадр, который на экране.
    const p = this.player;
    if (p) void p.seek(this.snapFrame(p.position())).catch(() => {});
  }
  toggle(which = this.active): void {
    void (this[which]?.playing ? this.stop() : this.play(1, which));
  }
  /** J и L: каждое нажатие вдвое быстрее. С зажатой K: четверть скорости. */
  shuttle(direction: 1 | -1): void {
    if (this.held) return void this.play(direction * 0.25);
    const playing = this.player?.playing;
    const next = playing && Math.sign(this.rate) === direction ? Math.min(8, Math.max(1, Math.abs(this.rate)) * 2) : 1;
    void this.play(direction * next);
  }
  hold(on: boolean): void {
    this.held = on;
    void this.stop();
  }

  seek(t: Tick, which: 'source' | 'program' = 'program', follow = true): void {
    const p = this[which];
    if (!p) return;
    const last = which === 'source' ? this.sourceLength() - this.step : Infinity;
    const at = this.snapFrame(Math.min(last, Math.max(0, t)));
    void p.seek(at).catch(() => {});
    if (which === 'program' && follow) this.reveal(at);
  }
  nudge(frames: number): void {
    const p = this.player;
    if (p) this.seek(this.snapFrame(p.position()) + frames * this.step, this.active);
  }
  /** Стрелки вверх и вниз: к соседней склейке на включённых дорожках. */
  jump(direction: 1 | -1): void {
    if (this.active === 'source') {
      const m = this.state.sourceMarks[this.state.source!] ?? NO_MARKS;
      const points = [0, m.in, m.out, this.sourceLength() - this.step].filter((x) => x !== null).sort((a, b) => a - b);
      const now = this.snapFrame(this.source!.position());
      const to = direction > 0 ? points.find((x) => x > now) : points.findLast((x) => x < now);
      if (to !== undefined) this.seek(to, 'source');
      return;
    }
    const points = editPoints(this.sequence, new Set(this.targeted()));
    const now = this.frame;
    const to = direction > 0 ? points.find((x) => x > now) : points.findLast((x) => x < now);
    if (to !== undefined) this.seek(to);
  }
  home(): void { this.seek(0, this.active); }
  end(): void { this.seek(this.endOf(this.active), this.active); }

  // ---------- вид таймлайна ----------

  /** Прокручивает так, чтобы точка была видна. */
  reveal(at: Tick): void {
    const { scale, scroll } = this.state;
    const width = this.viewport * scale;
    if (at < scroll || at > scroll + width) this.ui.setState({ scroll: Math.max(0, at - width * 0.2) });
  }
  zoom(factor: number, around?: Tick): void {
    const { scale, scroll } = this.state;
    const visible = this.playhead >= scroll && this.playhead <= scroll + this.viewport * scale;
    const at = around ?? (visible ? this.playhead : scroll + (this.viewport * scale) / 2);
    const max = Math.max(24_000, (sequenceEnd(this.sequence) * 1.5) / this.viewport);
    const next = Math.min(max, Math.max(MIN_SCALE, scale * factor));
    this.ui.setState({ scale: next, scroll: Math.max(0, at - ((at - scroll) / scale) * next) });
  }
  private beforeFit: { scale: number; scroll: Tick } | null = null;
  fit(): void {
    const end = sequenceEnd(this.sequence);
    if (!end) return;
    const { scale, scroll } = this.state;
    const all = Math.max(MIN_SCALE, (end * 1.03) / this.viewport);
    if (Math.abs(scale - all) < 1 && scroll === 0 && this.beforeFit) this.ui.setState(this.beforeFit);
    else {
      this.beforeFit = { scale, scroll };
      this.ui.setState({ scale: all, scroll: 0 });
    }
  }

  // ---------- точки входа и выхода ----------

  mark(edge: 'in' | 'out', clear = false): void {
    if (this.active === 'source') {
      const id = this.state.source!;
      const at = this.snapFrame(this.source!.position()) + (edge === 'out' ? this.step : 0);
      this.ui.setState((s) => ({ sourceMarks: { ...s.sourceMarks, [id]: this.withMark(s.sourceMarks[id], edge, clear ? null : at) } }));
    } else {
      const id = this.state.sequenceId;
      const at = this.frame + (edge === 'out' ? this.step : 0);
      this.ui.setState((s) => ({ marks: { ...s.marks, [id]: this.withMark(s.marks[id], edge, clear ? null : at) } }));
    }
  }
  private withMark(m: Marks = NO_MARKS, edge: 'in' | 'out', at: Tick | null): Marks {
    const next = { ...m, [edge]: at };
    // Вход правее выхода: прежняя вторая точка больше не имеет смысла.
    if (next.in !== null && next.out !== null && next.out <= next.in) return edge === 'in' ? { in: at, out: null } : { in: null, out: at };
    return next;
  }
  clearMarks(): void {
    if (this.active === 'source') this.ui.setState((s) => ({ sourceMarks: { ...s.sourceMarks, [s.source!]: NO_MARKS } }));
    else this.ui.setState((s) => ({ marks: { ...s.marks, [s.sequenceId]: NO_MARKS } }));
  }
  markSelection(): void {
    const items = this.selected();
    if (!items.length) return;
    this.ui.setState((s) => ({ marks: { ...s.marks, [s.sequenceId]: { in: Math.min(...items.map((i) => i.start)), out: Math.max(...items.map(endOf)) } } }));
  }

  // ---------- монтаж ----------

  /** Клипы для вставки файла: картинка на видеодорожку, звук на аудиодорожку. */
  clipsFor(ref: MediaRef, sourceIn: Tick, duration: Tick, to: { video: string | null; audio: string | null }, speed = 1): Clip[] {
    const base = { mediaRefId: ref.id, sourceIn, duration, ...(speed === 1 ? {} : { speed }) };
    return [
      ...(ref.kind !== 'audio' && to.video ? [{ ...base, trackId: to.video, audio: false }] : []),
      ...((ref.kind === 'audio' || ref.hasAudio) && ref.kind !== 'image' && to.audio ? [{ ...base, trackId: to.audio, audio: true }] : []),
    ];
  }

  insertSource(mode: 'insert' | 'overwrite', resolve?: 'speed' | 'trimEnd' | 'trimStart'): void {
    const id = this.state.source;
    const ref = id ? this.doc.document.mediaRefs[id] : undefined;
    if (!ref) return this.inform('chooseSource');
    const s = this.state.sourceMarks[ref.id] ?? NO_MARKS;
    const plan = planEdit(
      { sourceIn: s.in, sourceOut: s.out, sequenceIn: this.marks.in, sequenceOut: this.marks.out, playhead: this.frame, sourceLength: this.sourceLength() },
      ref.kind === 'image' ? 'trimEnd' : resolve,
    );
    if (plan.kind === 'empty') return this.report(new CommandError('NOTHING'));
    if (plan.kind === 'mismatch') return this.ui.setState({ dialog: { ...plan, kind: 'mismatch', mode } });
    const clips = this.clipsFor(ref, plan.sourceIn, plan.duration, this.patched(), plan.speed);
    if (!clips.length) return this.inform('noTargets');
    if (!this.run(placeClips, { at: plan.at, mode, clips })) return;
    // Плейхед встаёт за вставленным клипом: следующий ляжет встык.
    this.seek(plan.at + plan.duration);
    this.ui.setState((st) => ({ dialog: null, marks: { ...st.marks, [st.sequenceId]: NO_MARKS } }));
  }

  /** Перетаскивание из медиатеки. Несколько файлов ложатся друг за другом. */
  drop(refIds: string[], at: Tick, trackId: string | null, mode: 'insert' | 'overwrite'): void {
    const target = trackId ? this.sequence.tracks[trackId] : undefined;
    const p = this.patched();
    const lane = (kind: 'video' | 'audio') => {
      const list = this.tracks(kind);
      if (target?.kind === kind) return target.id;
      // Звук ложится на дорожку с тем же номером, что и картинка.
      const n = target ? this.tracks(target.kind).findIndex((t) => t.id === target.id) : 0;
      return target ? list[Math.min(n, list.length - 1)]!.id : (p[kind] ?? list[0]!.id);
    };
    let cursor = at;
    for (const id of refIds) {
      const ref = this.doc.document.mediaRefs[id];
      if (!ref) continue;
      const m = this.state.sourceMarks[id] ?? NO_MARKS;
      const from = m.in ?? 0;
      const duration = (m.out ?? this.sourceLength(id)) - from;
      const clips = this.clipsFor(ref, from, duration, { video: lane('video'), audio: lane('audio') });
      if (!clips.length || !this.run(placeClips, { at: cursor, mode, clips })) return;
      cursor += duration;
    }
    this.ui.setState({ focus: 'timeline' });
  }

  removeSelected(ripple: boolean): void {
    const { gap, selection, transition } = this.state;
    if (transition) {
      if (this.run(removeTransitions, { transitionIds: [transition] })) this.ui.setState({ transition: null });
    } else if (selection.size) {
      if (this.run(removeItems, { ids: [...selection], ripple })) this.ui.setState({ selection: new Set() });
    } else if (gap) {
      if (this.run(closeGaps, { trackId: gap.trackId, at: gap.at })) this.ui.setState({ gap: null });
    }
  }
  removeMarked(ripple: boolean): void {
    const { in: from, out: to } = this.marks;
    const start = from ?? 0;
    const finish = to ?? sequenceEnd(this.sequence);
    if ((from === null && to === null) || finish <= start) return this.inform('needMarks');
    if (!this.run(removeRange, { from: start, to: finish, trackIds: this.targeted(), ripple })) return;
    this.ui.setState((s) => ({ marks: { ...s.marks, [s.sequenceId]: NO_MARKS } }));
    if (ripple) this.seek(start);
  }
  closeAllGaps(): void {
    let any = false;
    for (const t of this.targeted()) {
      try {
        void this.doc.run(closeGaps, { sequenceId: this.state.sequenceId, trackId: t, at: null });
        any = true;
      } catch (e) {
        if (!(e instanceof CommandError)) throw e;
      }
    }
    if (!any) this.report(new CommandError('NOTHING'));
  }

  /** Клипы под точкой: выбранные, а если их там нет, то все на включённых дорожках. */
  private under(at: Tick): string[] {
    const hit = (i: Item) => i.start < at && endOf(i) > at;
    const chosen = this.selected().filter(hit);
    const targets = new Set(this.targeted());
    const list = chosen.length ? chosen : Object.values(this.sequence.items).filter((i) => hit(i) && targets.has(i.trackId));
    return list.map((i) => i.id);
  }
  razor(everywhere = false): void {
    const at = this.frame;
    const ids = everywhere ? Object.keys(this.sequence.items) : this.under(at);
    if (ids.length) this.run(splitItems, { ids, at });
    else this.report(new CommandError('NOTHING'));
  }
  /** Q и W: подрезать клип под плейхедом до плейхеда со сдвигом. */
  trimToPlayhead(edge: 'start' | 'end'): void {
    const at = this.frame;
    const ids = this.under(at);
    const first = ids.length ? this.sequence.items[ids[0]!]! : null;
    if (!first) return this.report(new CommandError('NOTHING'));
    const delta = edge === 'start' ? at - first.start : at - endOf(first);
    if (this.run(trimItems, { ids: expand(this.sequence, ids), edge, delta, ripple: true }) && edge === 'start') this.seek(first.start);
  }
  /** Точный сдвиг: +15 кадров или на таймкод (TL-37). */
  moveBy(delta: Tick): void {
    if (this.state.selection.size) this.run(moveItems, { ids: [...this.state.selection], delta });
  }

  toggleLink(): void {
    const items = this.selected();
    if (!items.length) return;
    const ids = items.map((i) => i.id);
    if (items.every((i) => i.linkId)) this.run(unlinkItems, { ids });
    else this.run(linkItems, { ids });
  }
  toggleEnabled(): void {
    const items = this.selected();
    if (items.length) this.run(enableItems, { ids: items.map((i) => i.id), enabled: !items[0]!.enabled });
  }
  replaceFromSource(): void {
    const id = this.state.source;
    const ids = [...this.state.selection];
    if (!id || !ids.length) return this.inform('chooseBoth');
    this.run(replaceClip, { ids, mediaRefId: id, sourceIn: this.state.sourceMarks[id]?.in ?? 0 });
  }

  select(ids: Iterable<string>, how: 'set' | 'add' | 'toggle' = 'set'): void {
    const next = new Set(how === 'set' ? [] : this.state.selection);
    const list = [...ids];
    const remove = how === 'toggle' && list.every((i) => next.has(i));
    for (const i of list) if (remove) next.delete(i); else next.add(i);
    this.ui.setState({ selection: next, gap: null, transition: null });
  }
  selectAll(): void { this.select(Object.keys(this.sequence.items)); }
  /** D: клип под плейхедом. */
  selectUnder(): void {
    const at = this.frame;
    const targets = new Set(this.targeted());
    const hit = Object.values(this.sequence.items).filter((i) => targets.has(i.trackId) && i.start <= at && endOf(i) > at);
    this.select(expand(this.sequence, hit.map((i) => i.id)));
  }

  copy(cut = false): void {
    const items = this.selected();
    if (!items.length) return;
    const from = Math.min(...items.map((i) => i.start));
    this.clipboard = items.map((i) => ({ ...i, start: i.start - from }));
    if (cut) this.removeSelected(false);
  }
  paste(mode: 'insert' | 'overwrite'): void {
    if (!this.clipboard.length) return;
    const at = this.frame;
    // Дорожки могло уже не быть, например после перехода в другую секвенцию.
    const items = this.clipboard.map((i) => (this.sequence.tracks[i.trackId] ? i : { ...i, trackId: this.tracks(i.audio ? 'audio' : 'video')[0]!.id }));
    if (this.run(pasteItems, { at, items, mode })) this.seek(at + Math.max(...items.map(endOf)));
  }

  /** F: открыть исходник на том же кадре. */
  matchFrame(): void {
    const at = this.frame;
    const over = [...this.tracks('video').reverse(), ...this.tracks('audio')].map((t) => t.id).filter((t) => !this.state.untargeted.has(t));
    const item = over.map((t) => Object.values(this.sequence.items).find((i) => i.trackId === t && i.start <= at && endOf(i) > at)).find((i) => i?.mediaRefId);
    if (!item) return this.report(new CommandError('NOTHING'));
    this.openSource(item.mediaRefId!);
    this.seek(sourceAt(item, at), 'source');
  }
  /** Shift+F: где этот кадр исходника стоит на таймлайне. */
  reverseMatch(): void {
    const id = this.state.source;
    if (!id || !this.source) return;
    const t = this.source.position();
    const item = Object.values(this.sequence.items).find((i) => i.mediaRefId === id && t >= i.sourceIn && t < i.sourceIn + Math.max(1, usedTicks(i)));
    if (!item) return this.inform('notUsed');
    this.ui.setState({ focus: 'timeline' });
    this.seek(item.start + Math.max(0, item.time.reverse ? clipTimeOf(item.time.curve, item.sourceIn + usedTicks(item) - t - 1) : clipTimeOf(item.time.curve, t - item.sourceIn)));
  }

  marker(): void {
    const at = this.frame;
    const here = Object.values(this.sequence.markers).find((m) => at >= m.at && at < m.at + Math.max(this.step, m.duration));
    if (here) return this.ui.setState({ dialog: { kind: 'marker', id: here.id } });
    this.run(putMarker, { marker: { id: crypto.randomUUID(), at, duration: 0, name: '', color: 'amber', kind: 'note', note: '' } });
  }
  jumpMarker(direction: 1 | -1): void {
    const points = Object.values(this.sequence.markers).map((m) => m.at).sort((a, b) => a - b);
    const now = this.frame;
    const to = direction > 0 ? points.find((x) => x > now) : points.findLast((x) => x < now);
    if (to !== undefined) this.seek(to);
  }

  travel(way: 'undo' | 'redo'): void {
    this.ui.setState({ draft: null, hint: null });
    try {
      this.doc[way]();
    } catch (e) {
      this.report(e);
    }
  }

  setQuality(quality: number): void {
    this.ui.setState({ quality });
    this.program?.setQuality(quality);
    this.source?.setQuality(quality);
  }
}
