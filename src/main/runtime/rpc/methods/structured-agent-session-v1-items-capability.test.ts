import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import { AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY } from '../../../../shared/protocol-version'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/desktop-renderer-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime-client-capabilities'
import { storedVisual } from '../../../../shared/view-spec/view-interaction.test-fixture'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { validateViewSpec } from '../../../../shared/view-spec/view-spec-validation'
import { STRUCTURED_CLIENT } from './structured-agent-session-rpc.test-fixture'
import {
  projectV1Item,
  projectV1ItemEvent,
  projectV1ItemHistory
} from './structured-agent-session-v1-items-capability'

const USER_ITEM: AgentJournalRenderItem = {
  itemId: 'user-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
}
const PLAN_ITEM: AgentJournalRenderItem = {
  itemId: 'plan-1',
  revision: 3,
  sequence: 7,
  sequenceIndex: 2,
  observedAt: 9,
  body: { kind: 'plan', version: 2, status: 'revised', text: 'Step one' }
}
const PLACEHOLDER_ITEM: AgentJournalRenderItem = {
  ...PLAN_ITEM,
  body: { kind: 'status', text: 'Update the app to see this.', tone: 'muted' }
}
const CURRENT_CLIENT = {
  ...STRUCTURED_CLIENT,
  clientCapabilities: [
    ...STRUCTURED_CLIENT.clientCapabilities,
    AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY
  ]
}

function page(items: AgentJournalRenderItem[]): AgentSessionHistoryPage {
  return {
    sessionId: 'session-1',
    epoch: 'a',
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: { epoch: 'a', sequence: 0 } },
    hasOlder: false,
    hasNewer: false
  }
}

const history: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM, PLAN_ITEM]) }
const batch: AgentSessionSubscribeEvent = {
  type: 'batch',
  sessionId: 'session-1',
  fence: 1,
  batch: {
    cursor: { epoch: 'a', sequence: 7 },
    items: [USER_ITEM, PLAN_ITEM],
    removedItemIds: [],
    submissions: []
  }
}

describe('v1 chat item capability at the RPC boundary', () => {
  it('publishes a status row with the envelope intact to a reader without the capability', () => {
    const projected = projectV1ItemHistory(STRUCTURED_CLIENT, history)
    expect(projected.page.items).toEqual([USER_ITEM, PLACEHOLDER_ITEM])
    expect(projected.page.items[0]).toBe(USER_ITEM)
    expect(PLAN_ITEM.body.kind).toBe('plan')

    const event = projectV1ItemEvent(STRUCTURED_CLIENT, batch)
    expect(event.type === 'batch' ? event.batch.items : []).toEqual([USER_ITEM, PLACEHOLDER_ITEM])
    expect(projectV1Item(STRUCTURED_CLIENT, PLAN_ITEM)).toEqual(PLACEHOLDER_ITEM)
  })

  it('keeps a decision readable for a reader without the capability', () => {
    const visual: AgentJournalRenderItem = {
      ...PLAN_ITEM,
      body: {
        kind: 'visual',
        viewId: 'view-1',
        version: 1,
        placement: 'inline',
        spec: { head: '{}', byteLength: 2, digest: 'd', truncated: false },
        interaction: { version: 1, mode: 'action', text: 'Ship it or wait?' }
      }
    }
    expect(projectV1Item(STRUCTURED_CLIENT, visual)?.body).toEqual({
      ...PLACEHOLDER_ITEM.body,
      text: 'Ship it or wait?\nUpdate the app to see this.'
    })
  })

  describe('a view that asks for a decision', () => {
    const DECISION = INTERACTIVE_VIEW_EXAMPLES.action
    const visual: AgentJournalRenderItem = { ...PLAN_ITEM, body: storedVisual(DECISION) }
    const passive: AgentJournalRenderItem = {
      ...PLAN_ITEM,
      body: storedVisual({
        title: 'Plan',
        root: { type: 'button', props: { label: 'Ship', action: 'go' } }
      })
    }
    const shown = (item: AgentJournalRenderItem | null | undefined) => {
      if (item?.body.kind !== 'visual') {
        throw new Error('expected a visual item')
      }
      return item.body
    }

    it('reaches a client that cannot draw the controls as a read-only summary on every read', () => {
      const ctx = CURRENT_CLIENT
      const event = projectV1ItemEvent(ctx, {
        ...batch,
        batch: { ...batch.batch, items: [visual] }
      })
      const reads = [
        projectV1Item(ctx, visual),
        projectV1ItemHistory(ctx, { ok: true, page: page([visual]) }).page.items[0],
        event.type === 'batch' ? event.batch.items[0] : null
      ]

      for (const read of reads) {
        const { spec, ...body } = shown(read)
        const { spec: _stored, ...kept } = shown(visual)
        expect(body).toEqual(kept)
        expect(spec.byteLength).toBe(Buffer.byteLength(spec.head))
        expect(validateViewSpec(JSON.parse(spec.head)).ok).toBe(true)
        expect(spec.head).toContain(DECISION.interaction?.text)
        expect(spec.head).not.toContain('"button"')
      }
    })

    it.each([
      ['this desktop, on its own host', DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES],
      [
        'this desktop, on a paired host',
        remoteRuntimeClientCapabilities(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
      ]
    ] as const)('reaches %s, which draws the controls, untouched', (_label, clientCapabilities) => {
      expect(projectV1Item({ clientKind: 'runtime', clientCapabilities }, visual)).toBe(visual)
    })

    it('leaves a passive view and a shortened one, which is read again whole, as they are', () => {
      const shortened = { ...visual, shortened: true as const }
      expect(projectV1Item(CURRENT_CLIENT, passive)).toBe(passive)
      expect(projectV1Item(CURRENT_CLIENT, shortened)).toBe(shortened)
    })
  })

  it.each([
    ['capable client', CURRENT_CLIENT],
    ['in-process caller', {}]
  ] as const)('hands a %s the same objects back', (_label, ctx) => {
    expect(projectV1ItemHistory(ctx, history)).toBe(history)
    expect(projectV1ItemEvent(ctx, batch)).toBe(batch)
    expect(projectV1Item(ctx, PLAN_ITEM)).toBe(PLAN_ITEM)
  })

  it('downgrades review rows even for a phone that already understands the v1 cards', () => {
    const review: AgentJournalRenderItem = {
      ...PLAN_ITEM,
      itemId: 'review-1',
      body: {
        kind: 'status',
        presentation: 'review-opened',
        text: 'https://github.com/owner/repo/pull/5\nActual title'
      }
    }
    const reviewHistory: AgentSessionHistoryResult = { ok: true, page: page([PLAN_ITEM, review]) }
    const reviewBatch: AgentSessionSubscribeEvent = {
      ...batch,
      batch: { ...batch.batch, items: [PLAN_ITEM, review] }
    }
    const placeholder = { ...review, body: PLACEHOLDER_ITEM.body }
    const oldHistory = projectV1ItemHistory(CURRENT_CLIENT, reviewHistory)
    expect(oldHistory.page.items).toEqual([PLAN_ITEM, placeholder])
    const oldEvent = projectV1ItemEvent(CURRENT_CLIENT, reviewBatch)
    expect(oldEvent.type === 'batch' && oldEvent.batch.items).toEqual([PLAN_ITEM, placeholder])
    expect(projectV1Item(CURRENT_CLIENT, review)).toEqual(placeholder)

    const desktop = {
      clientKind: 'runtime' as const,
      clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
    }
    expect(projectV1ItemHistory(desktop, reviewHistory)).toBe(reviewHistory)
    expect(projectV1ItemEvent(desktop, reviewBatch)).toBe(reviewBatch)
    expect(projectV1Item(desktop, review)).toBe(review)
  })
  it('returns the same object when nothing needs downgrading', () => {
    const plain: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM]) }
    expect(projectV1ItemHistory(STRUCTURED_CLIENT, plain)).toBe(plain)
    expect(projectV1Item(STRUCTURED_CLIENT, null)).toBeNull()
  })
})
