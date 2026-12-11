import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { createWorkspaceSourceResolver } from './scripts/workspace-source-exports.mjs'

const latchStorage = '\0mobile-pairing-latch-storage'

export default defineConfig({
  resolve: {
    alias: [
      ...createWorkspaceSourceResolver().aliases,
      {
        find: 'expo-crypto',
        replacement: resolve('mobile/src/test-support/expo-crypto-node.ts')
      },
      { find: '@react-native-async-storage/async-storage', replacement: latchStorage }
    ]
  },
  plugins: [
    {
      name: 'scratch-mobile-pairing-latch',
      resolveId: (id) => (id === latchStorage ? id : null),
      load: (id) =>
        id === latchStorage
          ? `const data = new Map()
             export default {
               async getItem(key) { return data.get(key) ?? null },
               async setItem(key, value) { data.set(key, value) }
             }`
          : null
    }
  ],
  test: {
    include: [
      'config/scripts/mobile-issues-paired.ts',
      'config/scripts/mobile-issues-paired-attachments.ts'
    ],
    testTimeout: 120_000
  }
})
