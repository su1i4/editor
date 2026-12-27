import { useEffect, useState } from 'react';

/** Токен приходит после #, чтобы не попасть в логи. undefined: ещё не прочитан, null: его нет. */
export function useHashToken(): string | null | undefined {
  const [token, setToken] = useState<string | null>();
  useEffect(() => setToken(location.hash.slice(1) || null), []);
  return token;
}
