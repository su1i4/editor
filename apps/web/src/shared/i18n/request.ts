import { LOCALES, type Locale } from '@editor/schema';
import { getRequestConfig } from 'next-intl/server';
import { cookies, headers } from 'next/headers';

const isLocale = (v: string | undefined): v is Locale => LOCALES.includes(v as Locale);

export default getRequestConfig(async () => {
  const saved = (await cookies()).get('locale')?.value;
  const accepted = (await headers()).get('accept-language')?.split(',').map((l) => l.trim().slice(0, 2).toLowerCase());
  const locale = isLocale(saved) ? saved : (accepted?.find(isLocale) ?? 'ru');
  return {
    locale,
    timeZone: 'Asia/Bishkek',
    messages: (await import(`../../../messages/${locale}.json`)).default,
  };
});
