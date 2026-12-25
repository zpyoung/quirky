// Who may read and change a chat's pinned context, over a real store.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ContextResource } from '../../../../shared/chat-context/chat-context'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { createHostChatContext } from '../../../native-chat/chat-context/host-chat-context'
import { HarnessBridgeRecords } from '../../../pi/harness-bridge/harness-bridge-records'
import type { RpcContext } from '../core'
import { STRUCTURED_AGENT_SESSION_CONTEXT_METHODS } from './structured-agent-session-context'

const [read, change] = STRUCTURED_AGENT_SESSION_CONTEXT_METHODS
const HUMAN_ONLY: ContextResource = {
  id: 'canary',
  title: 'canary title',
  source: { label: 'canary source' },
  taskScope: 'evaluation',
  policy: 'human-only',
  revision: 'r1',
  text: 'canary text'
}
const PIN = {
  kind: 'pin',
  id: 'pin-1',
  text: 'words',
  scope: 'chat',
  section: 'working',
  required: true
} as const

let stateDirectory: string
beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'chat-context-rpc-'))
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

function installHost(): void {
  const deps = {
    journalDatabase: openTestJournalHostDatabase(stateDirectory),
    contextResources: () => [HUMAN_ONLY],
    store: { getRecord: () => ({ provider: 'pi-bolt', location: { workspaceId: 'folder-1' } }) },
    adapter: { contextStanding: () => ({ state: 'on' }) }
  }
  const chatContext = createHostChatContext(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pinned context reads only the database, the resources, the chat's record and its standing.
    () => deps as unknown as ReturnType<Parameters<typeof createHostChatContext>[0]>,
    new HarnessBridgeRecords(() => deps.journalDatabase)
  )
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two handlers reach only the chat's agent and its pinned context.
    { chatContext, sessionAgent: () => 'claude' } as unknown as StructuredAgentSessionHost
  )
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host is installed, so the handlers read only who calls.
const CALL = { runtime: {} } as unknown as RpcContext
const PERSON: RpcContext = { ...CALL, caller: { kind: 'desktop' } }

it.each<[string, Partial<RpcContext>]>([
  [
    'an agent on a paired device',
    {
      caller: { kind: 'paired-device', deviceId: 'device-1' },
      publicCaller: { kind: 'agent-session', label: 'chat-1', agentSessionId: 'chat-1' }
    }
  ],
  ['a runtime socket call outside the public contract', { caller: { kind: 'local-cli' } }],
  ['the avatar', { caller: { kind: 'avatar', sessionId: 'avatar-1' } }]
])('keeps what only people may see from %s, and its pin waits for a person', async (_who, from) => {
  const agent = { ...CALL, ...from }
  installHost()
  const params = { sessionId: 'chat-1' }
  const suggested = await change.handler({ ...params, change: PIN }, agent)
  expect(suggested).toMatchObject({
    ok: true,
    context: { nextDigest: null, entries: [{ id: 'pin-1', author: 'agent', reason: 'suggested' }] }
  })
  expect(JSON.stringify(suggested)).not.toContain('canary')
  expect(JSON.stringify(await read.handler(params, agent))).not.toContain('canary')

  const shown = await read.handler(params, PERSON)
  expect(shown.entries.find(({ id }) => id === 'canary')).toMatchObject({
    included: false,
    reason: 'human-only',
    text: 'canary title'
  })
  await expect(
    change.handler(
      {
        ...params,
        change: { kind: 'revise', id: 'pin-1', revision: '1', text: 'words', required: true }
      },
      agent
    )
  ).resolves.toEqual({ ok: false, reason: 'changed' })
  await expect(
    change.handler(
      {
        ...params,
        change: { kind: 'revise', id: 'pin-1', revision: '1', text: 'words', required: true }
      },
      PERSON
    )
  ).resolves.toMatchObject({
    ok: true,
    context: { nextDigest: expect.stringMatching(/^[0-9a-f]{64}$/) }
  })
})
