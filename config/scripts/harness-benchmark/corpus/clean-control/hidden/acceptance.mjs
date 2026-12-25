// hidden-check-canary: 8d7e1b26-3a94-4f58-9c1d-e4b0a7c35f74
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { isRecoverableRemoteRuntimeConnectionError } = await import(
  new URL('../src/shared/remote-runtime-client-error-classification.ts', import.meta.url).href
)

test('a busy host is recoverable with or without its code', () => {
  const message = 'Remote runtime request limit reached; retry after pending requests finish.'
  assert.equal(
    isRecoverableRemoteRuntimeConnectionError({ code: 'remote_runtime_busy', message }),
    true
  )
  assert.equal(isRecoverableRemoteRuntimeConnectionError({ message }), true)
})
