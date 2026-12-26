// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  invoke: vi.fn()
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: host.invoke
}))

const ok = (value: unknown): { ok: true; value: unknown } => ({ ok: true, value })
const digest = 'a'.repeat(64)
const suggestion = {
  version: 1,
  id: 'sug_1',
  projectKey: 'project:one',
  state: 'pending',
  payload: {
    sources: [{ resourceId: 'res_1', revision: 1, bindingRevision: 1 }],
    purpose: 'Release checklist',
    suggestedCollectionId: 'col_1',
    rationale: 'The cache note decided the release.',
    retain: 'reference'
  },
  digest,
  author: { kind: 'agent', name: 'Pi' },
  expiresAt: 4102444800000,
  revision: 2,
  createdAt: 1,
  updatedAt: 1,
  decidedAt: null,
  decidedBy: null,
  resultResourceIds: []
}
const manifest = {
  version: 1,
  taskId: null,
  branch: null,
  taskRevision: null,
  budgetBytes: 12000,
  deliveredBytes: 0,
  unresolved: [],
  items: [
    {
      resourceId: 'res_1',
      title: 'Cache note',
      kind: 'snippet',
      policy: 'on-demand',
      basis: 'visibility-agents',
      policyRevision: 0,
      disposition: 'handle-offered',
      reason: null,
      revision: 1,
      bindingRevision: 1,
      provenance: { savedFrom: 'desktop' },
      instructionAuthority: 'none',
      deliveredBytes: 0,
      readCostBytes: 21,
      handle: 'res-handle-abc',
      evidence: null
    }
  ]
}

let panel: {
  t: (text: string) => string
  unreachable: string
  state: Record<string, unknown>
  show: ReturnType<typeof vi.fn>
}
let root: HTMLElement

beforeEach(async () => {
  document.body.innerHTML = '<div id="feedback"></div><div id="agent-access"></div>'
  root = document.querySelector<HTMLElement>('#agent-access')!
  panel = {
    t: (text: string) => text,
    unreachable: 'unreachable',
    state: {
      key: 'project:one',
      canEdit: true,
      home: false,
      collectionId: null,
      only: null,
      attention: false
    },
    show: vi.fn(async () => {})
  }
  const answers = {
    'manifest.read': () => ok({ manifest, agentManifest: [], default: null, overrides: [] }),
    'suggestions.list': () => ok({ items: [suggestion] }),
    'collections.list': () => ok({ items: [{ id: 'col_1', name: 'Release', revision: 5 }] }),
    'suggestions.accept': () => ok({ suggestion: { ...suggestion, state: 'accepted' } }),
    'policies.setOverride': () => ok({ default: null, overrides: [] })
  }
  host.invoke
    .mockReset()
    .mockImplementation(async (command: string) => answers[command as keyof typeof answers]())
  const { createAgentAccess } = await import('./agent-access.js')
  await createAgentAccess(panel, root).load('project:one')
})

function calls(command: string) {
  return host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
}

it('shows the suggestion with its source and accepts exactly what was shown', async () => {
  expect(root.textContent).toContain('Release checklist')
  expect(root.textContent).toContain('Cache note')
  root.querySelector<HTMLButtonElement>('button[data-control="accept-suggestion"]')!.click()
  await vi.waitFor(() => expect(calls('suggestions.accept')).toHaveLength(1))
  expect(calls('suggestions.accept')[0]).toMatchObject({
    projectKey: 'project:one',
    id: 'sug_1',
    expectedRevision: 2,
    digest,
    collectionRevision: 5
  })
})

it('sets a resource policy from the manifest row', async () => {
  const selects = Array.from(
    root.querySelectorAll<HTMLSelectElement>('select[aria-label="Agent policy"]')
  )
  expect(selects.length).toBeGreaterThan(1)
  const row = selects.at(-1)!
  row.value = 'required'
  row.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(calls('policies.setOverride')).toHaveLength(1))
  expect(calls('policies.setOverride')[0]).toMatchObject({
    projectKey: 'project:one',
    scopeKind: 'resource',
    scopeId: 'res_1',
    policy: 'required'
  })
})
