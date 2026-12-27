'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { LiveUpdates } from '@/features/live-updates';
import { ApiError } from '@/shared/api/client';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            // Повторяем только сбой сети: ответ «нет доступа» от повтора не изменится.
            retry: (n, e) => n < 2 && e instanceof ApiError && e.code === 'NETWORK',
          },
        },
      }),
  );
  return <QueryClientProvider client={client}><LiveUpdates />{children}</QueryClientProvider>;
}
