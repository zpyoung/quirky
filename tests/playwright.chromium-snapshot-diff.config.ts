import { defineConfig } from '@stablyai/playwright-test'

export default defineConfig({
  testDir: './e2e',
  testMatch: 'external-chromium-snapshot-diff.spec.ts',
  captureGitInfo: { commit: false, diff: false },
  forbidOnly: true,
  timeout: 120_000,
  workers: 1,
  reporter: 'list'
})
