import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../../../shared/agent-session-brainstorm/brainstorm-capability'
import { AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalBrainstormStepItem } from '../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import {
  projectBrainstormItem,
  projectBrainstormItemEvent,
  projectBrainstormItemHistory
} from './structured-agent-session-brainstorm-capability'
import {
  projectV1Item,
  projectV1ItemEvent,
  projectV1ItemHistory
} from './structured-agent-session-v1-items-capability'

const PLACEHOLDER = {
  kind: 'status',
  text: 'Brainstorm in progress. Update the app to answer it.'
}

const STEP: AgentJournalBrainstormStepItem = {
  kind: 'brainstorm-step',
  brainstormId: '11111111-1111-4111-8111-111111111111',
  stepId: '0001',
  step: { v: 1, kind: 'done', stage: 'hand-off', title: 'Done', message_md: 'ok' },
  state: 'open'
}

function row(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, sequence: 1, revision: 1, observedAt: 1, body }
}

const STEP_ROW = row('brainstorm-step-1', STEP)
const STATE_ROW = row('brainstorm-state-1', {
  kind: 'brainstorm-state',
  brainstormId: STEP.brainstormId,
  title: 'CSV export',
  slug: 'csv-export',
  workspaceKind: 'git',
  agentHasQuirk: false,
  stage: 'context',
  stages: ['context'],
  readOnly: true,
  decisions: [],
  threads: [],
  mocks: [],
  done: false
})
const MESSAGE_ROW = row('message-1', {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello' }]
})

const OLD_CLIENT = { clientKind: 'runtime' as const, clientCapabilities: ['other.v1'] }
const NEW_CLIENT = {
  clientKind: 'runtime' as const,
  clientCapabilities: [AGENT_SESSION_BRAINSTORM_CAPABILITY]
}
const IN_PROCESS = {}

function history(items: AgentJournalRenderItem[]): AgentSessionHistoryResult {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the downgrade reads only page.items.
  return { page: { items } } as unknown as AgentSessionHistoryResult
}

function batch(items: AgentJournalRenderItem[]): AgentSessionSubscribeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the downgrade reads only type and batch.items.
  return { type: 'batch', batch: { items } } as unknown as AgentSessionSubscribeEvent
}

describe('the brainstorm downgrade', () => {
  it('swaps both kinds for one status row for a client without the capability', () => {
    const projected = projectBrainstormItemHistory(
      OLD_CLIENT,
      history([MESSAGE_ROW, STEP_ROW, STATE_ROW])
    )

    expect(projected.page.items.map((item) => item.itemId)).toEqual([
      'message-1',
      'brainstorm-step-1',
      'brainstorm-state-1'
    ])
    expect(projected.page.items.map((item) => item.body)).toEqual([
      MESSAGE_ROW.body,
      PLACEHOLDER,
      PLACEHOLDER
    ])
  })

  it('leaves the journal item itself untouched', () => {
    const original = history([STEP_ROW])

    projectBrainstormItemHistory(OLD_CLIENT, original)

    expect(original.page.items[0]?.body.kind).toBe('brainstorm-step')
  })

  it('passes the items through for a client with the capability and for an in-process reader', () => {
    const page = history([STEP_ROW, STATE_ROW])

    expect(projectBrainstormItemHistory(NEW_CLIENT, page)).toBe(page)
    expect(projectBrainstormItemHistory(IN_PROCESS, page)).toBe(page)
  })

  it('returns the very same history when it holds no brainstorm item', () => {
    const page = history([MESSAGE_ROW])

    expect(projectBrainstormItemHistory(OLD_CLIENT, page)).toBe(page)
  })

  it('downgrades items on a live batch, a snapshot and a reset', () => {
    const projected = projectBrainstormItemEvent(OLD_CLIENT, batch([STEP_ROW, MESSAGE_ROW]))
    expect(projected.type === 'batch' && projected.batch.items.map((item) => item.body)).toEqual([
      PLACEHOLDER,
      MESSAGE_ROW.body
    ])

    for (const type of ['snapshot', 'reset'] as const) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the downgrade reads only type and page.items.
      const event = { type, page: { items: [STATE_ROW] } } as unknown as AgentSessionSubscribeEvent
      const next = projectBrainstormItemEvent(OLD_CLIENT, event)
      expect('page' in next ? next.page.items[0]?.body : undefined).toEqual(PLACEHOLDER)
    }
  })

  it('passes an event for a capable client, and one that is no item event, through unchanged', () => {
    const live = batch([STEP_ROW])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the downgrade checks only the event type, and an end frame carries no items.
    const end = { type: 'end' } as unknown as AgentSessionSubscribeEvent

    expect(projectBrainstormItemEvent(NEW_CLIENT, live)).toBe(live)
    expect(projectBrainstormItemEvent(OLD_CLIENT, end)).toBe(end)
  })

  it('downgrades a single item and passes a missing item and other kinds through', () => {
    expect(projectBrainstormItem(OLD_CLIENT, STEP_ROW)?.body).toEqual(PLACEHOLDER)
    expect(projectBrainstormItem(OLD_CLIENT, STEP_ROW)?.itemId).toBe('brainstorm-step-1')
    expect(projectBrainstormItem(OLD_CLIENT, null)).toBeNull()
    expect(projectBrainstormItem(OLD_CLIENT, MESSAGE_ROW)).toBe(MESSAGE_ROW)
    expect(projectBrainstormItem(NEW_CLIENT, STEP_ROW)).toBe(STEP_ROW)
  })
})

describe('where the v1 downgrade is applied', () => {
  it('also downgrades a brainstorm item in history, in events and in a single item', () => {
    expect(projectV1ItemHistory(OLD_CLIENT, history([STEP_ROW])).page.items[0]?.body).toEqual(
      PLACEHOLDER
    )
    const event = projectV1ItemEvent(OLD_CLIENT, batch([STATE_ROW]))
    expect(event.type === 'batch' && event.batch.items[0]?.body).toEqual(PLACEHOLDER)
    expect(projectV1Item(OLD_CLIENT, STEP_ROW)?.body).toEqual(PLACEHOLDER)
  })

  it('leaves a client that has both capabilities, and an in-process reader, with the real items', () => {
    const page = history([STEP_ROW])
    const both = {
      clientKind: 'runtime' as const,
      clientCapabilities: [
        AGENT_SESSION_BRAINSTORM_CAPABILITY,
        AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY
      ]
    }

    expect(projectV1ItemHistory(IN_PROCESS, page)).toBe(page)
    expect(projectV1ItemHistory(both, page)).toBe(page)
    expect(projectV1Item(IN_PROCESS, STEP_ROW)).toBe(STEP_ROW)
    expect(projectV1Item(both, STEP_ROW)).toBe(STEP_ROW)
  })
})
