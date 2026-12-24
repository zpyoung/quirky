import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY,
  viewInteractionSupport
} from '../agent-session-view-reply-capabilities'
import { isAdmissibleAgentJournalItemBody } from '../agent-session-journal-schemas'
import { checkStoredViewSpec } from './stored-view-spec'
import { viewInteractionState } from './view-interaction-record'
import {
  HISTORICAL_PASSIVE_SPEC_TEXT,
  INTERACTIVE_VIEWS,
  REFUSED_VIEWS,
  storedVisual
} from './view-interaction.test-fixture'
import { checkViewReply } from './view-reply-validation'
import { catalogGuide } from './view-spec-catalog'
import { checkViewSpec, validateViewSpec } from './view-spec-validation'

/** A journal body as a reader gets it: admitted by the schema, then handed on as written. */
function reopened(value: unknown) {
  const body: unknown = JSON.parse(JSON.stringify(value))
  if (!isAdmissibleAgentJournalItemBody(body) || body.kind !== 'visual') {
    throw new Error('expected a readable visual body')
  }
  return body
}

describe('interactive view specs', () => {
  it.each(INTERACTIVE_VIEWS)('round-trips %s through the journal', (_name, spec) => {
    expect(checkViewSpec(spec, { interaction: true })).toEqual({ ok: true, spec })
    const body = reopened(storedVisual(spec))
    expect(checkStoredViewSpec(JSON.parse(body.spec.head), body.interaction)).toEqual({
      ok: true,
      spec
    })
    expect(viewInteractionState(body)).toEqual({ status: 'available', version: 3 })
  })

  it.each(INTERACTIVE_VIEWS)('gives an older reader %s as a passive spec', (_name, spec) => {
    const { interaction: _dropped, ...content } = spec
    const read = validateViewSpec(JSON.parse(storedVisual(spec).spec.head))
    expect(read).toEqual({ ok: true, spec: content })
  })

  it.each(REFUSED_VIEWS)('refuses %s whole', (_name, spec, paths) => {
    const result = checkViewSpec(spec, { interaction: true })
    expect(result.ok ? [] : result.errors.map((error) => error.path)).toEqual(paths)
  })

  it('lets a choice mention credentials when nothing can be typed', () => {
    const [, spec] = INTERACTIVE_VIEWS[0]
    const interaction = { version: 1, mode: 'action', text: 'Rotate the API key now?' }
    expect(checkViewSpec({ ...spec, interaction }, { interaction: true }).ok).toBe(true)
  })

  it('lets a choice show a URL as code, which draws no link', () => {
    const [, spec] = INTERACTIVE_VIEWS[0]
    const url = { type: 'markdown', props: { text: 'Deploy to `https://example.com`?' } }
    const root = { ...spec.root, children: [url, ...(spec.root.children ?? [])] }
    expect(checkViewSpec({ ...spec, root }, { interaction: true }).ok).toBe(true)
  })

  it('refuses the metadata where the caller cannot serve replies', () => {
    expect(validateViewSpec(INTERACTIVE_VIEWS[0][1])).toEqual({
      ok: false,
      errors: ["interaction: unknown field 'interaction'; allowed: title, root"]
    })
  })
})

describe('views without readable metadata', () => {
  it('keeps a historical view readable and passive', () => {
    const content: unknown = JSON.parse(HISTORICAL_PASSIVE_SPEC_TEXT)
    const read = checkStoredViewSpec(content, undefined)
    expect(read).toEqual({ ok: true, spec: content })
    if (!read.ok) {
      return
    }
    const body = reopened(storedVisual(read.spec))
    expect(viewInteractionState(body)).toBeNull()
    expect(checkViewReply(read.spec, { actionId: 'go', values: {} })).toEqual({
      ok: false,
      reason: 'not-interactive'
    })
  })

  it('refuses metadata smuggled into the stored payload', () => {
    expect(checkStoredViewSpec(INTERACTIVE_VIEWS[0][1], undefined).ok).toBe(false)
  })

  it.each([
    ['a newer interaction version', { version: 2 }],
    ['a reply it cannot read', { reply: { from: 'a-newer-host' } }]
  ])('keeps the row and reads it as passive for %s', (_name, change) => {
    const stored = storedVisual(INTERACTIVE_VIEWS[0][1])
    const written = { ...stored, interaction: { ...stored.interaction, ...change } }
    expect(reopened(written).spec).toEqual(stored.spec)
    expect(viewInteractionState(reopened(written))).toBeNull()
  })
})

describe('the guide', () => {
  it('describes replies only as far as the host negotiated them', () => {
    const guide = (...capabilities: string[]) => catalogGuide(viewInteractionSupport(capabilities))
    const passive = guide()
    expect(passive).not.toContain('"interaction"')
    expect(passive).not.toContain('view wait')
    // a host that takes replies but publishes no interactive view has nothing to answer
    expect(guide(AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY)).toBe(passive)

    const publish = guide(AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY)
    expect(publish).toContain('cannot accept an answer')
    const reply = guide(
      AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
      AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
    )
    expect(reply).toContain('The user can answer once')
    expect(reply).not.toContain('cannot accept an answer')
  })
})
