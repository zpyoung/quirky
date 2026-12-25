import { beforeEach, expect, it } from 'vitest'
import { RUN_COST_VIEW } from '../../../packages/plugin-sdk/resource-views-fixtures'
import { AgentJournalItemBodySchema } from '../../../shared/agent-session-journal-schemas'
import type { AgentJournalVisualItem } from '../../../shared/agent-session-journal-v1-items'
import { resourceViewDefinition } from '../../../shared/plugins/resource-view-definition'
import { validateViewSpec } from '../../../shared/view-spec/view-spec-validation'
import { resourceViewChatCards, resourceViewDescription } from './resource-view-chat-card'
import { attach, hostTestState } from './structured-agent-session-host-test-harness'
import { HOST_TEST_SESSION } from './structured-agent-session-host-test-data'

const chat = { sessionId: HOST_TEST_SESSION, workspaceId: 'repo::/srv/checkout' }
const definition = resourceViewDefinition.parse(RUN_COST_VIEW)
const preview = {
  projectKey: 'project:p1',
  viewId: 'view_1b9d6bcd',
  content: { definition, addresses: {} }
}

beforeEach(async () => {
  await attach()
})

async function cards(): Promise<AgentJournalVisualItem[]> {
  const { items } = await hostTestState().host.journalSnapshot(HOST_TEST_SESSION)
  return items.flatMap((item) => (item.body.kind === 'visual' ? [item.body] : []))
}

it('puts a preview in the chat as a reference and closes it with the proposal', async () => {
  const card = await resourceViewChatCards(async () => hostTestState().host)(chat, preview)
  const { projectKey, viewId } = preview
  expect(await cards()).toEqual([
    expect.objectContaining({
      title: definition.title,
      placement: 'inline',
      resourceView: { projectKey, viewId }
    })
  ])
  const [row] = await cards()
  // Whatever a chat holds in its place, the row and its description stay.
  const damaged = AgentJournalItemBodySchema.parse({ ...row, resourceView: { viewId: 7 } })
  expect(damaged).toMatchObject({ kind: 'visual', spec: row?.spec, resourceView: undefined })
  await card?.close()
  expect(await cards()).toEqual([expect.objectContaining({ closed: true })])
})

it('describes the view, and nothing that it shows, to an app without saved views', () => {
  const spec = resourceViewDescription(definition)
  expect(validateViewSpec(spec)).toEqual({ ok: true, spec })
  const text = JSON.stringify(spec)
  expect(text).toContain(definition.description)
  expect(text).toContain('cost.micros')
  expect(text).not.toMatch(/project:p1|view_1b9d6bcd|"stat"|"table"/)
})
