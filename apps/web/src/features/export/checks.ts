import type { Problem } from '@editor/checks';
import { hasSource, inputCanDecode, missingFonts, sourceOfSpan, type FontBytes, type Luts, type Scene, type SourceSpec } from '@editor/engine';

/** Таблицу LUT удалили из пространства: эффект ничего не сделает, об этом говорим до экспорта. */
export function lutChecks(scene: Scene, luts: Luts): Problem[] {
  const lost = scene.layers.find((l) => l.look?.effects.some((e) => e.type === 'lut' && e.params.lut?.value && !luts[String(e.params.lut.value)]));
  return lost ? [{ rule: 'EX', key: 'lutLost', level: 'warn', strict: 'warn', at: lost.start }] : [];
}

/** Шрифт из витрины не скачался: без него ролик выйдет не таким, как на экране. Свой удалённый уже заменён запасным. */
export function fontChecks(scene: Scene, fonts: FontBytes): Problem[] {
  const lost = missingFonts(scene, fonts);
  if (!lost.length) return [];
  return [lost.some((k) => k.startsWith('g:')) ? { rule: 'CH-07', key: 'fontMissing', level: 'stop', strict: 'stop' } : { rule: 'CH-07', key: 'fontLost', level: 'warn', strict: 'warn' }];
}

/** Оригиналы, которые этот браузер не читает: вместо них пойдёт прокси, и об этом надо сказать. */
export async function proxyChecks(scene: Scene, sources: Record<string, SourceSpec>, nameOf: (refId: string) => string): Promise<Problem[]> {
  const ids = [...new Set(scene.layers.filter(hasSource).map(sourceOfSpan))].filter((id) => sources[id] && !sources[id].image);
  const found = await Promise.all(ids.map(async (id): Promise<Problem[]> => {
    const { original, proxy } = sources[id]!;
    if (original && (await inputCanDecode(original))) return [];
    return [{ rule: 'CH-14', key: proxy ? 'proxy' : 'unreadable', level: proxy ? 'warn' : 'stop', strict: proxy ? 'warn' : 'stop', values: { name: nameOf(id) }, runner: 'browser' }];
  }));
  return found.flat();
}
