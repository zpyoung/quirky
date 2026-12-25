import { describe, expect, it } from 'vitest'
import { AgentJournalItemBodySchema } from '../agent-session-journal-schemas'
import { AgentSessionViewReplyParams } from '../rpc-contract/agent-session-view-reply-params'
import { checkStoredViewSpec } from './stored-view-spec'
import { viewInteractionState, ViewReplyResultSchema } from './view-interaction-record'
import {
  ACCEPTED_REPLIES,
  EVERY_FIELD_VIEW,
  REFUSED_REPLIES,
  storedVisual
} from './view-interaction.test-fixture'
import { checkViewReply, initialViewReplyDraft, viewReplyRefusal } from './view-reply-validation'
import { INTERACTIVE_VIEW_EXAMPLES } from './view-spec-catalog-interaction'
import type { ViewSpec } from './view-spec-types'

type Submitted = { actionId: string; values: unknown }

const REQUEST = {
  envelope: {
    sessionId: 'session-alpha',
    clientOperationId: '1800000000000-00000000000000000000000000000001',
    expectedRuntimeFence: 1,
    payloadFingerprint: 'f'.repeat(64)
  },
  viewId: 'view-1',
  expectedVersion: 3
}

/** The host's side: the request schema, then the reply rules over the spec it stored. */
function hostOutcome(spec: ViewSpec, reply: Submitted) {
  const request = AgentSessionViewReplyParams.safeParse({ ...REQUEST, ...reply })
  if (!request.success) {
    return 'refused by the request schema'
  }
  const { spec: payload, interaction } = storedVisual(spec)
  const stored = checkStoredViewSpec(JSON.parse(payload.head), interaction)
  if (!stored.ok) {
    throw new Error('the stored view no longer validates')
  }
  return checkViewReply(stored.spec, request.data)
}

describe('view replies', () => {
  it.each(ACCEPTED_REPLIES)('client and host accept %s', (_name, spec, reply, resolved) => {
    expect(checkViewReply(spec, reply)).toEqual({ ok: true, reply: resolved })
    expect(hostOutcome(spec, reply)).toEqual({ ok: true, reply: resolved })
  })

  it.each(REFUSED_REPLIES)('client and host refuse %s', (_name, reply, paths) => {
    const client = checkViewReply(EVERY_FIELD_VIEW, reply)
    expect(client).toMatchObject({ ok: false, reason: 'invalid-values' })
    expect('errors' in client ? client.errors.map((error) => error.path) : []).toEqual(paths)
    expect(['refused by the request schema', client]).toContainEqual(
      hostOutcome(EVERY_FIELD_VIEW, reply)
    )
  })

  it('refuses an action the view lacks, and values sent with a plain choice', () => {
    const { action } = INTERACTIVE_VIEW_EXAMPLES
    const unknown = { actionId: 'approve', values: {} }
    expect(checkViewReply(action, unknown)).toEqual({ ok: false, reason: 'unknown-action' })
    expect(hostOutcome(action, unknown)).toEqual({ ok: false, reason: 'unknown-action' })
    expect(checkViewReply(action, { actionId: 'keep', values: { why: 'x' } })).toMatchObject({
      reason: 'invalid-values',
      errors: [{ path: 'values.why' }]
    })
  })

  it('never repeats a submitted value in an error', () => {
    const result = checkViewReply(EVERY_FIELD_VIEW, {
      actionId: 'save',
      values: {
        channel: 'private-channel',
        targets: ['private-target'],
        ticket: 'private-ticket',
        contact: 'private-contact'
      }
    })
    expect(result).toMatchObject({ ok: false, reason: 'invalid-values' })
    expect(JSON.stringify(result)).not.toContain('private-')
  })

  it('refuses a request that carries its own wording', () => {
    const reply = { actionId: 'keep', values: {} }
    expect(AgentSessionViewReplyParams.safeParse({ ...REQUEST, ...reply }).success).toBe(true)
    expect(
      AgentSessionViewReplyParams.safeParse({ ...REQUEST, ...reply, actionLabel: 'Approve' })
        .success
    ).toBe(false)
  })

  it('starts a draft from the defaults, which the host never fills in itself', () => {
    const draft = initialViewReplyDraft(EVERY_FIELD_VIEW, 3)
    expect(draft).toEqual({
      viewVersion: 3,
      values: { targets: ['mac'], 'bake-days': 0, notify: false }
    })
    const answered = { channel: 'beta', ticket: 'FAB-82' }
    expect(
      checkViewReply(EVERY_FIELD_VIEW, {
        actionId: 'save',
        values: { ...draft.values, ...answered }
      }).ok
    ).toBe(true)
    expect(checkViewReply(EVERY_FIELD_VIEW, { actionId: 'save', values: answered })).toMatchObject({
      reason: 'invalid-values'
    })
  })
})

describe('view interaction state', () => {
  const [, spec, , resolved] = ACCEPTED_REPLIES[1]
  const stored = storedVisual(spec)
  const reply = { ...resolved, viewVersion: 3, messageId: 'message-1' }

  it('takes a reply only while open and only at the version shown', () => {
    const open = viewInteractionState(stored)
    expect(viewReplyRefusal(open, 3)).toBeUndefined()
    expect(viewReplyRefusal(open, 2)).toBe('stale-version')
    expect(viewReplyRefusal(viewInteractionState({ ...stored, closed: true }), 3)).toBe('closed')
    expect(viewReplyRefusal(null, 3)).toBe('not-interactive')
  })

  it('keeps the accepted reply readable after the view closes', () => {
    if (!stored.interaction) {
      throw new Error('expected an interactive view')
    }
    const answered = { ...stored, version: 4, interaction: { ...stored.interaction, reply } }
    const body = AgentJournalItemBodySchema.parse(
      JSON.parse(JSON.stringify({ ...answered, closed: true }))
    )
    expect(body).toEqual({ ...answered, closed: true })
    const state = viewInteractionState({ ...answered, closed: true })
    expect(state).toEqual({ status: 'answered', reply })
    expect(viewReplyRefusal(state, 4)).toBe('answered')
  })

  it("reads a newer host's refusal reason as unrecognized", () => {
    expect(ViewReplyResultSchema.parse({ ok: false, reason: 'a-newer-reason' })).toEqual({
      ok: false,
      reason: 'unrecognized'
    })
  })
})
