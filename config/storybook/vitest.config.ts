import { storybookTest } from '@storybook/addon-vitest/vitest-plugin'
import { playwright } from '@vitest/browser-playwright'
import { defineProject } from 'vitest/config'

const executablePath = process.env.QUIRKY_BROWSER_EXECUTABLE

export default defineProject({
  // The addon loads Storybook's viteFinal and project annotations from this directory.
  plugins: [storybookTest({ configDir: import.meta.dirname })],
  test: {
    name: 'storybook',
    // Use the same IPv4 loopback origin for HTTP and the browser RPC socket.
    api: { host: '127.0.0.1' },
    // CI gives each bounded batch a fresh Chromium process. Run its files one
    // at a time so renderer graphs from different files don't overlap.
    ...(process.env.CI ? { fileParallelism: false } : {}),
    isolate: true,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(executablePath ? { launchOptions: { executablePath } } : {}),
      instances: [{ browser: 'chromium' }]
    }
  }
})
