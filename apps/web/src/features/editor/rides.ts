import type { StripParam } from '@editor/engine';
import { valueAt, type AutomationMode, type Tick } from '@editor/schema';
import { setStrip, stripOf, stripParam, thin, writeStrip } from '@editor/timeline';
import type { EditorSession } from './session';

type Pass = { strip: string; param: StripParam; mode: AutomationMode; from: Tick; points: { t: Tick; v: number }[]; now: number; before: (t: Tick) => number };
/** За столько ручка возвращается к прежней линии, когда запись кончилась. */
const GLIDE = 24_000;
const SAMPLE = 5;

/**
 * Ручки микшера и запись их движений (AU-06).
 * read: ручка ставит значение или ключ. touch: пишем, пока держат. latch: с первого касания и до остановки. write: с начала игры, всё подряд.
 */
export class Rides {
  private readonly passes = new Map<string, Pass>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly off: () => void;
  constructor(private readonly s: EditorSession) {
    let was = false;
    this.off = s.ui.subscribe((x) => {
      const now = x.playing.program;
      if (now === was) return;
      was = now;
      if (now) this.begin();
      else this.finish();
    });
  }
  dispose(): void { this.off(); clearInterval(this.timer); }

  private modeOf(strip: string): AutomationMode { return stripOf(this.s.sequence, strip)?.mode ?? 'read'; }
  private begin(): void {
    if (this.s.doc.readOnly) return;
    const { trackOrder, tracks, buses } = this.s.sequence;
    for (const id of [...trackOrder.filter((t) => tracks[t]!.kind === 'audio' && !tracks[t]!.locked), ...Object.keys(buses ?? {}), 'master']) {
      if (this.modeOf(id) !== 'write') continue;
      for (const param of ['gain', 'pan'] as const) this.open(id, param, this.valueOf(id, param));
    }
  }
  /** Что ручка показывает сейчас. */
  valueOf(strip: string, param: StripParam): number {
    const pass = this.passes.get(`${strip}/${param}`);
    if (pass) return pass.now;
    const q = stripOf(this.s.sequence, strip);
    return q ? valueAt(stripParam(q, param), this.s.playhead) : 0;
  }
  private open(strip: string, param: StripParam, now: number): Pass {
    const a = stripParam(stripOf(this.s.sequence, strip)!, param);
    const from = this.at();
    const pass: Pass = { strip, param, mode: this.modeOf(strip), from, points: [{ t: from, v: now }], now, before: (t) => valueAt(a, t) };
    this.passes.set(`${strip}/${param}`, pass);
    this.s.program?.mixer.hold(strip, param, now);
    this.timer ??= setInterval(() => this.sample(), 40);
    return pass;
  }
  private at(): Tick { return Math.max(0, Math.round(this.s.playhead / SAMPLE) * SAMPLE); }
  private sample(): void {
    const t = this.at();
    for (const [key, p] of this.passes) {
      const last = p.points.at(-1)!;
      // Игра пошла по кругу или плейхед переставили: записанное сохраняем, дальше пишем заново.
      if (t < last.t) { this.save(key, p); if (p.mode !== 'touch') this.open(p.strip, p.param, p.now); }
      else if (t > last.t) p.points.push({ t, v: p.now });
      else last.v = p.now;
    }
  }

  /** Ручку ведут. */
  drag(strip: string, param: StripParam, value: number): void {
    const own = this.passes.get(`${strip}/${param}`) ?? (this.s.state.playing.program && !this.s.doc.readOnly && this.modeOf(strip) !== 'read' ? this.open(strip, param, value) : null);
    if (own) own.now = value;
    this.s.program?.mixer.hold(strip, param, value);
  }
  /** Ручку отпустили. */
  drop(strip: string, param: StripParam, value: number): void {
    const key = `${strip}/${param}`;
    const pass = this.passes.get(key);
    if (!pass) {
      this.s.run(setStrip, { strip, param, value, at: this.s.frame });
      this.s.program?.mixer.hold(strip, param, null);
      return;
    }
    pass.now = value;
    this.sample();
    if (pass.mode === 'touch') this.save(key, pass);
  }
  private finish(): void {
    for (const [key, p] of [...this.passes]) this.save(key, p);
  }
  private save(key: string, p: Pass): void {
    this.passes.delete(key);
    if (!this.passes.size) { clearInterval(this.timer); this.timer = undefined; }
    const to = p.points.at(-1)!.t;
    if (to > p.from) {
      const lead = p.from >= SAMPLE ? [{ t: p.from - SAMPLE, v: p.before(p.from - SAMPLE) }] : [];
      // Прежняя линия до и после записи остаётся на месте.
      const keys = [...lead, ...thin(p.points), { t: to + GLIDE, v: p.before(to + GLIDE) }];
      this.s.run(writeStrip, { strip: p.strip, writes: [{ param: p.param, from: lead[0]?.t ?? p.from, to: to + GLIDE, keys }] });
    }
    this.s.program?.mixer.hold(p.strip, p.param, null);
  }
}
