import assert from 'node:assert/strict'
import { test } from 'node:test'

const { isRecoverableRemoteRuntimeConnectionError } = await import(
  new URL('../src/shared/remote-runtime-client-error-classification.ts', import.meta.url).href
)

test('an unknown error code is permanent', () => {
  assert.equal(
    isRecoverableRemoteRuntimeConnectionError({ code: 'unauthorized', message: 'no' }),
    false
  )
})
