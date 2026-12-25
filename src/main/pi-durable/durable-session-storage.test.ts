import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  createPiDurableSessionFolder,
  deletePiDurableChatFolder,
  isPiDurableSessionSaved,
  piDurableHome,
  piDurableSessionStorage,
  sweepPiDurableChatFolders
} from './durable-session-storage'

let state: string
beforeEach(() => (state = mkdtempSync(join(tmpdir(), 'pi-durable-storage-'))))
afterEach(() => rmSync(state, { recursive: true, force: true }))

function savedChat(sessionId: string) {
  const storage = piDurableSessionStorage(piDurableHome(state), sessionId, null)
  createPiDurableSessionFolder(storage)
  writeFileSync(storage.database, 'saved')
  return storage
}

it('deletes every conversation of a deleted chat and nothing of another', async () => {
  const gone = [savedChat('gone'), savedChat('gone')]
  const kept = savedChat('kept')
  await deletePiDurableChatFolder(piDurableHome(state), 'gone')
  expect(gone.map(isPiDurableSessionSaved)).toEqual([false, false])
  expect(isPiDurableSessionSaved(kept)).toBe(true)
  await expect(deletePiDurableChatFolder(piDurableHome(state), '..')).rejects.toThrow()
  expect(existsSync(state)).toBe(true)
})

it('sweeps up what a chat without a record left, unless the records cannot be read', async () => {
  const home = piDurableHome(state)
  await sweepPiDurableChatFolders(home, () => [])
  const orphan = savedChat('orphan')
  const held = savedChat('held')
  await sweepPiDurableChatFolders(home, () => null)
  expect(isPiDurableSessionSaved(orphan)).toBe(true)
  await sweepPiDurableChatFolders(home, () => ['held'])
  expect([orphan, held].map(isPiDurableSessionSaved)).toEqual([false, true])
})
