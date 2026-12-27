/**
 * В Chrome и Safari может не быть кыргызских дат: вместо них молча подставляется язык системы.
 * Поэтому для ky свои слова, для остальных обычный Intl.
 */
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const KY = { minute: 'мүнөт', hour: 'саат', day: 'күн' };
const TIME_ZONE = 'Asia/Bishkek';

const dayMonth = (date) => {
  const parts = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'numeric', timeZone: TIME_ZONE }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return [get('day'), get('month')];
};

export function formatDay(date, locale) {
  if (locale === 'ky') {
    const [day, month] = dayMonth(date);
    return `${day}-${MONTHS[month - 1]}`;
  }
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: TIME_ZONE }).format(date);
}

/** Сколько прошло. Старше 30 дней: дата. Часы сервера могут спешить, поэтому будущее считаем за «сейчас». */
export function formatAgo(date, now, locale) {
  const minutes = Math.floor((now - date) / 60_000);
  if (minutes < 1) return locale === 'ky' ? 'азыр эле' : new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second');
  const [n, unit] =
    minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  if (unit === 'day' && n > 30) return formatDay(date, locale);
  return locale === 'ky' ? `${n} ${KY[unit]} мурун` : new Intl.RelativeTimeFormat(locale).format(-n, unit);
}
