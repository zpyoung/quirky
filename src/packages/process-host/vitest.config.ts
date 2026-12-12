import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { conditions: ['quirky-source'] },
  // pinned to the package's own tsconfig: test files sit outside tsconfig.json, so the lookup would climb into the app's root chain
  oxc: { tsconfig: fileURLToPath(new URL('./tsconfig.test.json', import.meta.url)) },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    pool: 'forks',
    maxWorkers: 2,
    testTimeout: 30_000
  }
})
