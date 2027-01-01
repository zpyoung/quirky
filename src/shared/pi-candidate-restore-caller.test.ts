import { expect, it, vi } from 'vitest'
import { restorePiCandidate } from './pi-candidate-restore-caller'

const RESTORED = { ok: true, files: [{ path: 'a.txt', state: 'restored' }] }
const CURSOR = { epoch: 'e', sequence: 1 }

function restoreWith(
  call: () => Promise<unknown>,
  readObjective: () => Promise<string | null> = async () => 'objective-1'
) {
  return restorePiCandidate(
    { call, readFence: async () => 7, newOperationId: () => 'operation-1' },
    'session-1',
    { candidate: 1, previewId: 'preview-1' },
    readObjective
  )
}

it.each([
  [
    'what the host restored',
    { ok: true, replayed: false, fence: 7, cursor: CURSOR, value: RESTORED },
    RESTORED
  ],
  [
    'why the files were left alone',
    {
      ok: true,
      replayed: false,
      fence: 7,
      cursor: CURSOR,
      value: { ok: false, reason: 'unsaved' }
    },
    { ok: false, reason: 'unsaved' }
  ],
  [
    'that nothing ran when the host refused the request',
    { ok: false, refusal: { code: 'stale_runtime_fence', message: 'moved on' } },
    { ok: false, reason: 'failed' }
  ],
  [
    'that it can’t tell what an unreadable answer means',
    { files: [] },
    { ok: false, reason: 'unconfirmed' }
  ]
])('says %s', async (_what, answer, expected) => {
  expect(await restoreWith(async () => answer)).toEqual(expected)
})

it('never says the files were put back when the answer was lost', async () => {
  const lost = vi.fn(async () => {
    throw new Error('the connection dropped')
  })
  expect(await restoreWith(lost)).toEqual({ ok: false, reason: 'unconfirmed' })
})

it('asks nothing of a host whose objective nobody can read', async () => {
  const call = vi.fn(async () => null)
  expect(await restoreWith(call, async () => null)).toEqual({ ok: false, reason: 'failed' })
  expect(call).not.toHaveBeenCalled()
})
