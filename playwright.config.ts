import { existsSync } from 'node:fs';
import { defineConfig } from 'playwright/test';

const executablePath =
  process.env.MCF_CHROMIUM ?? (existsSync('/tmp/chromium') ? '/tmp/chromium' : undefined);
export default defineConfig({
  testDir: './browser',
  testMatch: '*.spec.ts',
  timeout: 30_000,
  use: {
    headless: true,
    launchOptions: { ...(executablePath && { executablePath }), args: ['--no-sandbox'] },
  },
  reporter: 'line',
});
