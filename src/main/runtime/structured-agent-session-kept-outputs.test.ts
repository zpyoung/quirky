import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { JournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { KEPT_OUTPUT_BOUNDS, KeptOutputs } from '../pi/harness-bridge/kept-outputs'
import {
  ensureStructuredAgentSessionHost,
  stopStructuredAgentSessionRuntime
} from './structured-agent-session-runtime'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-structured-kept-outputs-'))
})
afterEach(async () => {
  await stopStructuredAgentSessionRuntime().catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

it('drops week-old tool output when the host starts, with no chat open', async () => {
  const database = JournalHostDatabase.open(root)
  const aWeekAgo = Date.now() - KEPT_OUTPUT_BOUNDS.ageMs
  const text = 'export const value = 1'
  new KeptOutputs(
    () => database,
    () => aWeekAgo
  ).keep(
    { session: 'chat-1', workspace: 'folder-1' },
    {
      operation: '1111111111111111',
      tool: 'read',
      path: 'src/a.ts',
      revision: createHash('sha256').update(text).digest('hex'),
      supersededBy: null,
      text
    }
  )
  database.close()

  await ensureStructuredAgentSessionHost({
    logger: createStructuredAgentSessionLogger(),
    stateDirectory: root,
    hostId: 'local',
    claimKeyId: 'key-1',
    resolveWorkspacePath: async () => root,
    resolveEnvironment: async () => ({}),
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'managed' as const })
  })
  await stopStructuredAgentSessionRuntime()

  const after = JournalHostDatabase.open(root)
  expect(after.db.prepare('SELECT operation, text FROM journal_kept_outputs').all()).toEqual([
    { operation: '1111111111111111', text: null }
  ])
  after.close()
})
