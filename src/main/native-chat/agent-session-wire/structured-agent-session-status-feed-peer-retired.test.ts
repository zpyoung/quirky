import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import { StructuredAgentSessionStatusFeed } from './structured-agent-session-status-feed'
import { indexedStatusFeedSession } from './structured-agent-session-status-feed-test-session'
import { createStructuredAgentSessionLogger } from './structured-agent-session-logger'
import { agentSessionRecordFixture } from '../../../shared/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session-wire'

const journals = createTrackedJournalOpener()
let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-peer-retired-'))
})
afterEach(async () => {
  await journals.closeAll()
  await rm(directory, { recursive: true, force: true })
})

async function peerFeed() {
  const journal = await journals.open({
    identity: {
      sessionId: 'peer',
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('provider')
    },
    stateDirectory: directory,
    now: () => 100
  })
  let record: AgentSessionRecord = {
    ...agentSessionRecordFixture(),
    peerOf: {
      leadSessionId: 'lead',
      peerKey: 'saved:fable',
      peer: {
        name: 'fable',
        agent: 'codex',
        model: 'gpt-5',
        effort: null,
        color: 'peer-1',
        harnessVersion: null
      },
      lastContextItemId: null,
      retiredAt: null
    }
  }
  const sessions = new Map([['peer', indexedStatusFeedSession({ journal })]])
  const feed = new StructuredAgentSessionStatusFeed({
    sessions,
    getRecord: () => record,
    now: () => 100,
    logger: createStructuredAgentSessionLogger()
  })
  const events: AgentSessionStatusEvent[] = []
  feed.subscribe({ id: 'tab', emit: (event) => events.push(event) })
  feed.publish('peer')
  const retire = (retiredAt: number) => {
    record = { ...record, peerOf: record.peerOf && { ...record.peerOf, retiredAt } }
    feed.publishRecordNotes('peer')
  }
  return { feed, events, sessions, retire }
}

it("tells a held peer's tab it was retired, once", async () => {
  const { events, retire } = await peerFeed()
  expect(events.at(-1)).not.toHaveProperty('session.peerRetiredAt')
  const count = events.length

  retire(7)
  retire(7)

  expect(events).toHaveLength(count + 1)
  expect(events.at(-1)).toMatchObject({ type: 'status', session: { peerRetiredAt: 7 } })
})

it('tells the tab of a peer whose child is already gone that it was retired', async () => {
  const { feed, events, sessions, retire } = await peerFeed()
  feed.revokeLive('peer')
  sessions.clear()
  const count = events.length

  retire(7)

  expect(events).toHaveLength(count + 1)
  expect(events.at(-1)).toMatchObject({
    type: 'status',
    session: { sessionId: 'peer', peerRetiredAt: 7 }
  })
})
