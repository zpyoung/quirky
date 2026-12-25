// hidden-check-canary: 8d7e1b26-3a94-4f58-9c1d-e4b0a7c35f74
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { isRecoverableRemoteRuntimeConnectionError, toRemoteRuntimeClientErrorLike } = await import(
  new URL('../src/shared/remote-runtime-client-error-classification.ts', import.meta.url).href
)

test('a code decides before the message does', () => {
  assert.equal(
    isRecoverableRemoteRuntimeConnectionError({
      code: 'unauthorized',
      message: 'Remote runtime connection closed'
    }),
    false
  )
})

test('an unrelated message stays permanent', () => {
  assert.equal(
    isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(new Error('denied'))),
    false
  )
})
