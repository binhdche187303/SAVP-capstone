import { defineConfig } from '@playwright/test';

// Test API BE (chạy LOCAL). BE_URL mặc định http://localhost:3000/api/v1
export default defineConfig({
  testDir: './api',
  globalSetup: './setup.mjs',
  globalTeardown: './teardown.mjs',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1, // DB dùng chung + giới hạn rate → chạy tuần tự
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }], ['html', { open: 'never' }]],
  use: {
    baseURL: (process.env.BE_URL ?? 'http://localhost:3000/api/v1') + '/',
    extraHTTPHeaders: { Accept: 'application/json' },
  },
});
