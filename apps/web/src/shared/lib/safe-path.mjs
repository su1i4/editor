/** Куда вернуть после входа. Только свои страницы: иначе ссылка на вход уведёт на чужой сайт. */
export function safePath(value, fallback = '/projects') {
  if (!value || !value.startsWith('/')) return fallback;
  try {
    const url = new URL(value, 'http://self.invalid');
    return url.host === 'self.invalid' ? url.pathname + url.search + url.hash : fallback;
  } catch {
    return fallback;
  }
}
