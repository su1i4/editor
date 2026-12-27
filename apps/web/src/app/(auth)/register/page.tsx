import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RegisterForm } from '@/features/auth';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('register') };
}

export default async function Page() {
  const t = await getTranslations('auth');
  return (
    <>
      <h1 className="text-2xl font-semibold">{t('register')}</h1>
      <RegisterForm />
    </>
  );
}
