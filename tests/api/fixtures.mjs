import { test as base, expect, request } from '@playwright/test';

export const ROLES = ['sysadmin', 'bizadmin', 'manager', 'employee', 'guard', 'teacher', 'student'];

export const PASSWORD = 'Mock@12345';
export const emailOf = (r) => `mock.${r}@mock.local`;
/** Biển test duy nhất được phép dùng (đề phòng sync HGVision thật) */
export const TEST_PLATES = ['99A99999', '99A99998', '99A99997', '99A99996'];



export const BASE_URL = (process.env.BE_URL ?? 'http://localhost:3000/api/v1') + '/';
const baseURL = BASE_URL;
import { readFileSync } from 'node:fs';
const tokens = () => JSON.parse(readFileSync(new URL('../.auth/tokens.json', import.meta.url)));

export async function login(email, password = PASSWORD) {
  const ctx = await request.newContext({ baseURL });
  const res = await ctx.post('auth/login', { data: { email, password } });
  const status = res.status();
  const text = await res.text();
  await ctx.dispose();
  return { status: () => status, json: async () => JSON.parse(text), text: async () => text };
}

export const test = base.extend({
  ids: [async ({}, use) => { await use({}); }, { scope: 'worker' }],
  api: [
    async ({ ids }, use) => {
      const out = {};
      for (const r of ROLES) {
        const t = tokens()[r];
        ids[r] = t.id;
        out[r] = await request.newContext({
          baseURL,
          extraHTTPHeaders: { Authorization: `Bearer ${t.token}`, Accept: 'application/json' },
        });
      }
      await use(out);
      for (const c of Object.values(out)) await c.dispose();
    },
    { scope: 'worker' },
  ],
  anon: [
    async ({}, use) => {
      const c = await request.newContext({ baseURL });
      await use(c);
      await c.dispose();
    },
    { scope: 'worker' },
  ],
});
export { expect };

/** Gọi 1 endpoint với mọi role, trả về map role → status */
export async function statusByRole(api, method, url, data) {
  const out = {};
  for (const r of ROLES) out[r] = (await api[r][method](url, data ? { data } : undefined)).status();
  return out;
}
