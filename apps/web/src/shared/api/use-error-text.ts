import { useTranslations } from 'next-intl';
import { ApiError } from './client';

export function useErrorText() {
  const t = useTranslations('errors');
  return (e: unknown): string => t(e instanceof ApiError ? e.code : 'INTERNAL');
}
