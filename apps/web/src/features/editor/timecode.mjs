/**
 * Ввод времени (TL-37). «+15» и «-2:00» сдвигают, «1:02:03:04» задаёт место, «230» читается с конца: 2 секунды 30 кадров.
 * Возвращает номер кадра или null.
 */
export function parseTimecode(text, now, base) {
  const m = /^([+-])?\s*([\d:;.\s]+)$/.exec(text.trim());
  if (!m) return null;
  const digits = m[2].replace(/[;.\s]+/g, ':');
  let parts;
  if (digits.includes(':')) parts = digits.split(':');
  else if (m[1] && digits.length <= 2) parts = [digits];
  else parts = digits.padStart(Math.ceil(digits.length / 2) * 2, '0').match(/../g);
  if (!parts || parts.length > 4 || parts.some((p) => p === '' || !/^\d+$/.test(p))) return null;
  const [f, s = 0, min = 0, h = 0] = parts.map(Number).reverse();
  const frames = ((h * 60 + min) * 60 + s) * base + f;
  return Math.max(0, m[1] ? now + (m[1] === '-' ? -frames : frames) : frames);
}
