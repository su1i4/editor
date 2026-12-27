import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.AUTH_LIMIT_PER_MINUTE = '10';

test('перебор пароля упирается в лимит', async (t) => {
  const { boot, Client, stop } = await import('./helpers.js');
  await boot();
  t.after(() => stop());
  const codes: number[] = [];
  for (let i = 0; i < 12; i++) {
    codes.push((await new Client().post('/auth/login', { email: 'a@test.kg', password: 'nope' })).status);
  }
  assert.deepEqual(codes, [...Array(10).fill(401), 429, 429]);
});
