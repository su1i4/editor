import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { Block, Message, ModelReply, ModelRequest, Usage } from '@editor/agent';
import type { AiRole } from '@editor/schema';
import { APICallError, generateText, jsonSchema, Output, tool, type AssistantContent, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';

export type Vendor = 'anthropic' | 'openai' | 'google';
export const VENDOR_NAMES: Record<Vendor, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google' };
type Rate = { input: number; cached: number; write: number; output: number };
/** Доллары за миллион токенов, декабрь 2026. over: длинный запрос дороже целиком. */
const RATES: Record<string, Rate & { over?: Rate & { from: number } }> = {
  'claude-sonnet-5-6': { input: 2, cached: 0.1, write: 2.5, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cached: 0.01, write: 0.125, output: 0.5, over: { from: 100_000, input: 0.5, cached: 0.05, write: 0.625, output: 2.5 } },
  'gpt-6.2-sol': { input: 2, cached: 0.1, write: 2.5, output: 10, over: { from: 272_000, input: 4, cached: 0.2, write: 5, output: 15 } },
  'gpt-6-luna': { input: 0.1, cached: 0.01, write: 0.125, output: 0.5, over: { from: 272_000, input: 0.2, cached: 0.02, write: 0.25, output: 0.75 } },
  // Цена 3.8 Flash с 1 января 2027. На бесплатном ключе Google денег не берёт, но в дневной предел расход всё равно идёт по этой цене.
  'gemini-3.8-flash': { input: 1.5, cached: 0.15, write: 1.5, output: 7.5 },
  'gemini-3.5-flash-lite': { input: 0.3, cached: 0.03, write: 0.3, output: 2.5 },
};
/** Модель без цены в таблице не запускаем: расход тогда не посчитать и дневной предел не удержать. */
export function priceOf(model: string, u: Usage): number {
  const base = RATES[model];
  if (!base) throw new Error(`Нет цены для модели ${model}`);
  const total = u.input + u.cached + u.written;
  const r = base.over && total > base.over.from ? base.over : base;
  return (u.input * r.input + u.cached * r.cached + u.written * r.write + u.output * r.output) / 1e6;
}

type Choice = { vendor: Vendor; model: string };
/** Основная и запасная (раздел 36). Меняется настройкой AI_MODEL_SMALL=openai:gpt-6-luna,anthropic:claude-haiku-5-5. */
const DEFAULTS: Record<AiRole, string> = {
  main: 'anthropic:claude-sonnet-5-6,openai:gpt-6.2-sol,google:gemini-3.8-flash,google:gemini-3.5-flash-lite',
  small: 'openai:gpt-6-luna,anthropic:claude-haiku-5-5,google:gemini-3.5-flash-lite',
  vision: 'anthropic:claude-haiku-5-5,openai:gpt-6-luna,google:gemini-3.5-flash-lite',
};

/** Все поставщики не отвечают. off: ключи не подходят, ждать нечего. */
export class ProviderDown extends Error {
  constructor(readonly off: boolean, message: string) { super(message); }
}
export type ModelsConfig = { env: NodeJS.ProcessEnv; log: (line: string) => void; /** Паузы между повторами, мс. */ waits?: number[]; timeout?: number };

const CACHE = { anthropic: { cacheControl: { type: 'ephemeral' as const } } };

export class Models {
  private readonly make: Partial<Record<Vendor, (model: string) => LanguageModel>> = {};
  private readonly choices: Record<AiRole, Choice[]>;
  constructor(private readonly o: ModelsConfig) {
    const { env } = o;
    if (env.ANTHROPIC_API_KEY) { const p = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) }); this.make.anthropic = (m) => p(m); }
    if (env.OPENAI_API_KEY) { const p = createOpenAI({ apiKey: env.OPENAI_API_KEY, ...(env.OPENAI_BASE_URL ? { baseURL: env.OPENAI_BASE_URL } : {}) }); this.make.openai = (m) => p.responses(m); }
    if (env.GEMINI_API_KEY) { const p = createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY, ...(env.GEMINI_BASE_URL ? { baseURL: env.GEMINI_BASE_URL } : {}) }); this.make.google = (m) => p(m); }
    this.choices = Object.fromEntries((Object.keys(DEFAULTS) as AiRole[]).map((role) => [role, (env[`AI_MODEL_${role.toUpperCase()}`] || DEFAULTS[role]).split(',').map((x) => {
      const [vendor, model] = x.trim().split(':') as [Vendor, string];
      if (!VENDOR_NAMES[vendor] || !RATES[model]) throw new Error(`AI_MODEL_${role.toUpperCase()}: не знаю ${x}`);
      return { vendor, model };
    }).filter((c) => this.make[c.vendor])])) as Record<AiRole, Choice[]>;
  }
  /** Что умеем и кому уходит материал: это видит человек в окне согласия. */
  can(): string[] {
    const roles = (Object.keys(this.choices) as AiRole[]).filter((r) => this.choices[r].length);
    const vendors = new Set(roles.flatMap((r) => this.choices[r].map((c) => VENDOR_NAMES[c.vendor])));
    return [...roles, ...[...vendors].map((v) => `vendor:${v}`)];
  }

  think = (r: ModelRequest): Promise<ModelReply> => this.first(r.role, async ({ vendor, model }) => {
    const tools: ToolSet = Object.fromEntries(r.tools.map((t) => [t.name, tool({ description: t.description, inputSchema: jsonSchema(t.schema) })]));
    const out = await generateText({
      model: this.make[vendor]!(model),
      messages: [{ role: 'system', content: r.system, providerOptions: CACHE }, ...toMessages(r.messages, vendor)], allowSystemInMessages: true,
      tools, maxRetries: 0, maxOutputTokens: 16_000, abortSignal: signalOf(r.signal, this.o.timeout),
      providerOptions: { openai: { store: false }, anthropic: {} },
    });
    const usage = usageOf(out.usage);
    return {
      text: out.text, calls: out.toolCalls.map((c) => ({ id: c.toolCallId, name: c.toolName, args: c.input })), usage, model, cost: priceOf(model, usage),
      extra: { vendor, messages: out.responseMessages.filter((m) => m.role === 'assistant') },
    };
  });

  /** Кадры и вопрос, ответ по схеме. Проверяет его тот, кто спросил: поставщик схему иногда нарушает. */
  see = (o: { system: string; parts: ({ text: string } | { image: Uint8Array; mime: string })[]; schema: Record<string, unknown>; signal?: AbortSignal }): Promise<{ data: unknown; cost: number; model: string }> => this.first('vision', async ({ vendor, model }) => {
    const out = await generateText({
      model: this.make[vendor]!(model), messages: [{ role: 'system', content: o.system, providerOptions: CACHE }, { role: 'user', content: o.parts.map((p) => ('text' in p ? { type: 'text' as const, text: p.text } : { type: 'file' as const, mediaType: p.mime, data: p.image })) }],
      allowSystemInMessages: true, output: Output.object({ schema: jsonSchema(o.schema) }), maxRetries: 0, maxOutputTokens: 8000, abortSignal: signalOf(o.signal, this.o.timeout), providerOptions: { openai: { store: false } },
    });
    const usage = usageOf(out.usage);
    return { data: out.output as unknown, cost: priceOf(model, usage), model };
  });

  /** Три попытки у первого поставщика, затем второй (33.6). Отказ по ключу повторять незачем. */
  private async first<T>(role: AiRole, call: (c: Choice) => Promise<T>): Promise<T> {
    const waits = this.o.waits ?? [1000, 4000];
    let [last, off] = ['нет ключей', true];
    for (const c of this.choices[role]) {
      for (let n = 0; ; n++) {
        try { return await call(c); } catch (e) {
          if ((e as Error).name === 'AbortError') throw e;
          if (!APICallError.isInstance(e) && (e as Error).name !== 'TimeoutError' && !/fetch failed|network|socket/i.test(String(e))) throw e;
          const status = APICallError.isInstance(e) ? e.statusCode : undefined;
          // Текста запроса в журнале быть не должно: только код и причина.
          last = `${c.vendor} ${c.model}: ${status ?? ''} ${String((e as Error).message).slice(0, 200)}`;
          this.o.log(`модель: ${last}, попытка ${n + 1}`);
          const denied = status === 401 || status === 403;
          if (!denied) off = false;
          if (denied || status === 400 || status === 404 || n >= waits.length) break;
          await new Promise((r) => setTimeout(r, waits[n]));
        }
      }
    }
    throw new ProviderDown(off, last);
  }
}

const signalOf = (s: AbortSignal | undefined, timeout = 180_000) => (s ? AbortSignal.any([s, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout));
const usageOf = (u: { inputTokens?: number | undefined; outputTokens?: number | undefined; inputTokenDetails?: { cacheReadTokens?: number | undefined; cacheWriteTokens?: number | undefined } }): Usage => {
  const [cached, written] = [u.inputTokenDetails?.cacheReadTokens ?? 0, u.inputTokenDetails?.cacheWriteTokens ?? 0];
  return { input: Math.max(0, (u.inputTokens ?? 0) - cached - written), cached, written, output: u.outputTokens ?? 0 };
};

/** Наши сообщения в формат SDK. Тому же поставщику возвращаем его собственный ответ целиком: в нём подписи размышлений. */
export function toMessages(list: readonly Message[], vendor: Vendor): ModelMessage[] {
  const out: ModelMessage[] = [];
  list.forEach((m, n): void => {
    const extra = m.extra as { vendor: Vendor; messages: ModelMessage[] } | undefined;
    if (m.role === 'assistant') {
      if (extra?.vendor === vendor) { out.push(...extra.messages); return; }
      const content: Exclude<AssistantContent, string> = [];
      for (const b of m.content) { if (b.type === 'text') content.push({ type: 'text', text: b.text }); else if (b.type === 'call') content.push({ type: 'tool-call', toolCallId: b.call.id, toolName: b.call.name, input: b.call.args ?? {} }); }
      out.push({ role: 'assistant', content });
      return;
    }
    const results = m.content.filter((b): b is Extract<Block, { type: 'result' }> => b.type === 'result');
    const last = n === list.length - 1;
    if (results.length) {
      out.push({ role: 'tool', content: results.map((b, k) => ({
        type: 'tool-result' as const, toolCallId: b.id, toolName: b.name,
        output: b.images?.length ? { type: 'content' as const, value: [{ type: 'text' as const, text: b.text }, ...b.images.map((i) => ({ type: 'file' as const, mediaType: i.mime, data: { type: 'data' as const, data: i.data } }))] } : b.error ? { type: 'error-text' as const, value: b.text } : { type: 'text' as const, value: b.text },
        ...(last && k === results.length - 1 ? { providerOptions: CACHE } : {}),
      })) } as ModelMessage);
    }
    const rest = m.content.filter((b) => b.type === 'text' || b.type === 'image');
    if (rest.length) out.push({ role: 'user', content: rest.map((b) => (b.type === 'text' ? { type: 'text' as const, text: b.text, ...(b.cache ? { providerOptions: CACHE } : {}) } : { type: 'file' as const, mediaType: b.mime, data: b.data })) });
  });
  return out;
}
