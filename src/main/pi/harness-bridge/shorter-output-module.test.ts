import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import type { HostModuleCall } from './host-module'
import { KeptOutputs } from './kept-outputs'
import { shorterOutputModule } from './shorter-output-module'

let stateDirectory: string
beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'shorter-output-'))
})
afterEach(() => {
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

function openChat() {
  const notes: (string | null)[] = []
  const call: HostModuleCall = {
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' },
    turnId: null,
    runBoundary: null,
    turnOf: async () => null,
    checks: null,
    knowledge: null,
    capabilities: null,
    signal: new AbortController().signal,
    views: null,
    cards: 'on-request',
    toolStarted: async () => {},
    reported: () => [],
    remember: () => {},
    command: () => {},
    note: (text) => notes.push(text)
  }
  const module = shorterOutputModule(
    new KeptOutputs(() => openTestJournalHostDatabase(stateDirectory)),
    (part) => part === 'native-compaction'
  )
  return { call, module, notes }
}

const TEXT = 'first part, second part'
const piece = (part: number, text: string, operation = '1111111111111111') => ({
  operation,
  tool: 'bash',
  path: null,
  revision: createHash('sha256').update(TEXT).digest('hex'),
  supersededBy: null,
  part,
  parts: 2,
  text
})

it('keeps an original only when its last piece completes it', async () => {
  const { call, module } = openChat()
  const keep = async (...args: Parameters<typeof piece>) =>
    module.requests.keep(piece(...args), call)
  const recall = async () => module.requests.recall({ operation: '1111111111111111' }, call)

  expect(await keep(1, 'second part')).toEqual({ kept: false })
  expect(await keep(0, 'first part, ')).toEqual({ kept: false })
  expect(await keep(1, 'second part', '2222222222222222')).toEqual({ kept: false })
  expect(await keep(1, 'second part')).toEqual({ kept: false })
  expect(await recall()).toEqual({ state: 'unknown' })

  expect(await keep(0, 'first part, ')).toEqual({ kept: false })
  expect(await keep(1, 'second part')).toEqual({ kept: true })
  expect(await recall()).toMatchObject({ state: 'kept', text: TEXT })
})

it('qualifies a compacted conversation by what the build was shown to do', async () => {
  const { call, module } = openChat()
  expect(await module.requests.terms({}, call)).toEqual({
    nativeCompaction: true,
    signedCompaction: false
  })
})
