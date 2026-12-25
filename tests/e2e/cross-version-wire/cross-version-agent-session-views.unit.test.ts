// A view that asks for a decision, between this build and a real published release. A released
// client reads the question and never a control it cannot submit; a released host is told nothing
// it would refuse. Old passive rows look the same on both sides.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resourceViewDescription } from '../../../src/main/native-chat/agent-session-wire/resource-view-chat-card'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY,
  viewInteractionSupport
} from '../../../src/shared/agent-session-view-reply-capabilities'
import { isAdmissibleAgentJournalRenderItem } from '../../../src/shared/agent-session-journal-schemas'
import type { AgentJournalVisualItem } from '../../../src/shared/agent-session-journal-v1-items'
import {
  AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../src/shared/protocol-version'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../src/shared/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../src/shared/remote-runtime-client-capabilities'
import { listResourceViews } from '../../../src/shared/plugins/resource-view-client'
import { resourceViewDefinition } from '../../../src/shared/plugins/resource-view-definition'
import { utf8Length } from '../../../src/shared/view-spec/view-spec-check-state'
import {
  HISTORICAL_PASSIVE_SPEC_TEXT,
  storedVisual
} from '../../../src/shared/view-spec/view-interaction.test-fixture'
import {
  VIEW_DEFINITION_EXAMPLE,
  VIEW_PRODUCER_EXAMPLES
} from '../../../src/shared/view-spec/view-producer-examples'
import { resolveBaselineReleaseRef } from './release-checkout'
import { installableHost, structuredHostStub } from './structured-agent-session-host-fixture'
import { callBuild } from './structured-agent-session-surface-execution'
import {
  envelope,
  ITEM_DETAIL_METHOD,
  paramsFor,
  resetOperationIds,
  SESSION,
  WORKSPACE
} from './structured-agent-session-surface-manifest'
import {
  loadAgentSessionWireBuild,
  WORKING_TREE,
  type AgentSessionWireBuild
} from './versioned-agent-session-wire'

const SUITE_TIMEOUT_MS = 180_000
const THIS_CLIENT = remoteRuntimeClientCapabilities(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
const FORM = VIEW_PRODUCER_EXAMPLES.form.spec
const PROPOSAL = VIEW_DEFINITION_EXAMPLE.definition
/** What the owner's apps ask of the host that keeps the project's views. */
const SAVED_VIEW_METHODS = ['change', 'decide', 'list', 'open'].map(
  (name) => `plugins.resourceViews.${name}`
)
const QUESTION = 'Which channel, how many days to bake, and should we notify support?'

const row = (body: AgentJournalVisualItem) => ({
  itemId: 'item-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body
})
const OPEN = row(storedVisual(FORM))
const ANSWERED = row({
  ...OPEN.body,
  interaction: {
    version: 1,
    mode: 'form',
    text: QUESTION,
    reply: {
      viewVersion: 3,
      messageId: 'reply-message',
      actionId: 'use-plan',
      actionLabel: 'Use this plan',
      fields: [
        { id: 'channel', question: 'Which channel?', value: 'beta', optionLabels: ['Beta'] },
        { id: 'bake-days', question: 'Days to bake?', value: 3 },
        { id: 'notify-support', question: 'Notify support?', value: true }
      ]
    }
  }
})
const PROPOSED = row({
  ...storedVisual(resourceViewDescription(resourceViewDefinition.parse(PROPOSAL))),
  title: PROPOSAL.title,
  resourceView: { projectKey: 'project:service', viewId: 'view_1b9d6bcd' }
})
const { interaction: _none, ...passiveBody } = OPEN.body
const PASSIVE = row({
  ...passiveBody,
  spec: {
    head: HISTORICAL_PASSIVE_SPEC_TEXT,
    byteLength: utf8Length(HISTORICAL_PASSIVE_SPEC_TEXT),
    digest: 'digest',
    truncated: false
  }
})

let current: AgentSessionWireBuild
let baseline: AgentSessionWireBuild

beforeAll(async () => {
  current = await loadAgentSessionWireBuild(WORKING_TREE)
  baseline = await loadAgentSessionWireBuild(resolveBaselineReleaseRef())
}, SUITE_TIMEOUT_MS)

/** The release's own list without the views it could not read, so the day one ships them this
 *  still describes a client from before. */
function releasedClient(...extra: string[]): string[] {
  const later = [
    AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY,
    AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY
  ]
  return [
    ...baseline.capabilities.filter((capability) => !later.some((each) => each === capability)),
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    ...extra
  ]
}

describe('views read by a released client from the current host', () => {
  afterEach(() => current.installStructuredHost(null))

  /** The item as the client gets it in a page and, for a shortened row, when it asks for it whole. */
  async function readsOf(item: typeof OPEN, clientCapabilities: readonly string[]) {
    const host = structuredHostStub(SESSION, WORKSPACE)
    host.history.mockReturnValue({ ok: true, page: { items: [item] } })
    host.journalSnapshot.mockReturnValue({
      sessionId: SESSION,
      cursor: { epoch: 'epoch-a', sequence: 1 },
      items: [item],
      submissions: []
    })
    await current.installStructuredHost(installableHost(host))
    const client = { clientKind: 'runtime' as const, clientCapabilities }
    const [page] = await callBuild(
      current,
      'agentSession.history',
      paramsFor('agentSession.history'),
      client
    )
    const [whole] = await callBuild(
      current,
      ITEM_DETAIL_METHOD,
      paramsFor(ITEM_DETAIL_METHOD),
      client
    )
    expect(page).toMatchObject({ ok: true })
    expect(whole).toMatchObject({ ok: true })
    return [page?.result, whole?.result].map((result) => {
      const found: unknown =
        typeof result === 'object' && result !== null && 'item' in result
          ? result.item
          : Object(Object(result).page).items?.[0]
      if (!isAdmissibleAgentJournalRenderItem(found)) {
        throw new Error(`not a row this build reads: ${JSON.stringify(found)}`)
      }
      return found
    })
  }

  it.each([
    ['an open form', () => OPEN, ['Beta / Stable', 'Answer in a message.']],
    ['an answered form', () => ANSWERED, ['Use this plan', '"Beta"', '"3"', '"Yes"']]
  ] as const)('shows %s as text, with no control to press', async (_name, item, words) => {
    for (const read of await readsOf(
      item(),
      releasedClient(AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY)
    )) {
      const head = read.body.kind === 'visual' ? read.body.spec.head : ''
      for (const word of [QUESTION, ...words]) {
        expect(head).toContain(word)
      }
      expect(head).not.toMatch(/"type":"(?:button|field)"/)
    }
  })

  it('gives a client from before views the question, in a row its own reader accepts', async () => {
    const { AgentJournalRenderItemSchema: released } = await baseline.clientProjection()
    for (const read of await readsOf(OPEN, releasedClient())) {
      expect(read.body).toMatchObject({ kind: 'status', text: expect.stringContaining(QUESTION) })
      expect(() => released.parse(read)).not.toThrow()
    }
  })

  it('describes a view that waits for review, in a row that a released client reads', async () => {
    const { AgentJournalRenderItemSchema: released } = await baseline.clientProjection()
    for (const read of await readsOf(
      PROPOSED,
      releasedClient(AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY)
    )) {
      expect(released.parse(read)).toMatchObject({
        body: { kind: 'visual', spec: { head: expect.stringContaining(PROPOSAL.description) } }
      })
    }
  })

  it('leaves an old passive row as it was, for a released client and for this one', async () => {
    for (const capabilities of [
      releasedClient(AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY),
      THIS_CLIENT
    ]) {
      expect(await readsOf(PASSIVE, capabilities)).toEqual([PASSIVE, PASSIVE])
    }
  })

  it('sends this client the form whole', async () => {
    expect(await readsOf(OPEN, THIS_CLIENT)).toEqual([OPEN, OPEN])
  })
})

describe('views published and answered against each host', () => {
  beforeEach(() => resetOperationIds())

  it('guards a revision exactly where the host advertises it', async () => {
    const method = 'agentSession.view.patch'
    const fields = { viewId: 'view-1', patch: { ops: [] }, expectedVersion: 1 }
    const params = { envelope: envelope({ method, fields, fence: 1 }), ...fields }
    for (const build of [current, baseline]) {
      const advertised = build.capabilities.includes(
        AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY
      )
      await build.installStructuredHost(installableHost(structuredHostStub(SESSION, WORKSPACE)))
      try {
        const replies = await callBuild(build, method, params, {
          clientKind: 'runtime',
          clientCapabilities: current.capabilities
        })
        expect(replies, `${build.label} must answer exactly once`).toHaveLength(1)
        const understood = !['method_not_found', 'invalid_argument'].includes(
          replies[0]?.error?.code ?? ''
        )
        expect(understood, `${build.label}: ${JSON.stringify(replies[0])}`).toBe(advertised)
      } finally {
        await build.installStructuredHost(null)
      }
    }
  })

  it('offers an answer only where the host has the method, and is told once where it does not', async () => {
    const method = 'agentSession.view.reply'
    for (const build of [current, baseline]) {
      const offered = viewInteractionSupport(build.capabilities) === 'reply'
      expect(build.capabilities.includes(AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY)).toBe(
        offered
      )
      expect(build.methodNames.includes(method), build.label).toBe(offered)
      if (!offered) {
        const replies = await callBuild(build, method, paramsFor(method), {
          clientKind: 'runtime',
          clientCapabilities: current.capabilities
        })
        expect(replies).toMatchObject([{ ok: false, error: { code: 'method_not_found' } }])
      }
    }
  })

  it('asks for saved views only a host that has every method for them', async () => {
    expect(current.capabilities).toContain(PLUGIN_RESOURCE_VIEWS_CAPABILITY)
    for (const build of [current, baseline]) {
      const offered = build.capabilities.includes(PLUGIN_RESOURCE_VIEWS_CAPABILITY)
      expect(
        build.methodNames.filter((name) => name.startsWith('plugins.resourceViews.')),
        build.label
      ).toEqual(offered ? SAVED_VIEW_METHODS : [])
      if (!offered) {
        const ask = vi.fn()
        const port = {
          capabilities: async () => build.capabilities,
          list: ask,
          open: ask,
          decide: ask,
          change: ask
        }
        expect(await listResourceViews(port, { projectKey: 'project:service' })).toEqual({
          status: 'trouble',
          reason: 'unsupported_host'
        })
        expect(ask).not.toHaveBeenCalled()
      }
    }
  })
})
