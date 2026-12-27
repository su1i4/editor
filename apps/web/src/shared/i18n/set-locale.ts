import type { Locale } from '@editor/schema';

/** true, если язык действительно сменился и страницу надо обновить. */
export function saveLocale(locale: Locale): boolean {
  const changed = !document.cookie.split('; ').includes(`locale=${locale}`);
  document.cookie = `locale=${locale}; path=/; max-age=31536000; samesite=lax`;
  return changed;
}
