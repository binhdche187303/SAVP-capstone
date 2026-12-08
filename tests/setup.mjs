// Đăng nhập 1 lần/role, cache token → tránh rate-limit login (5 lần/5 phút/email).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from '@playwright/test';
import { ROLES, PASSWORD, emailOf, BASE_URL } from './api/fixtures.mjs';
export const clearLoginLimit = () => execFileSync('docker', ['exec', 'capstone-redis', 'sh', '-c',
  "redis-cli --scan --pattern '*rate_limit:login:*' | xargs -r redis-cli del"], { stdio: 'ignore' });
export default async () => {
  clearLoginLimit();
  const ctx = await request.newContext({ baseURL: BASE_URL });
  const out = {};
  for (const r of ROLES) {
    const res = await ctx.post('auth/login', { data: { email: emailOf(r), password: PASSWORD } });
    if (res.status() !== 200) throw new Error(`login ${r}: ${res.status()} ${await res.text()}`);
    const b = await res.json();
    out[r] = { token: b.data.accessToken, id: b.data.user.id };
  }
  await ctx.dispose();
  mkdirSync('.auth', { recursive: true });
  writeFileSync('.auth/tokens.json', JSON.stringify(out));
};
