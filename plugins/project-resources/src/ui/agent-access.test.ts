// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  invoke: vi.fn(),
  copyText: vi.fn((_text: string) => true)
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: host.invoke
}))
vi.mock('@quirky/plugin-sdk/copy-text', () => ({ copyText: host.copyText }))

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
    'suggestions.knowledgeCopy': () => ok({ text: 'server-copy-text' }),
    'policies.setOverride': () => ok({ default: null, overrides: [] })
  }
  host.copyText.mockClear()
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

it('never lets a delayed earlier read repopulate after revocation or clear', async () => {
  const { createAgentAccess } = await import('./agent-access.js')
  const access = createAgentAccess(panel, root)
  let resolveStale: (value: unknown) => void = () => {}
  const stale = new Promise<unknown>((resolve) => {
    resolveStale = resolve
  })
  // The first load is still in flight when a revoked refresh answers instead.
  host.invoke.mockImplementation(async (command: string) => {
    if (command === 'manifest.read') {
      return stale
    }
    if (command === 'suggestions.list') {
      return ok({ items: [suggestion] })
    }
    return ok({ items: [{ id: 'col_1', name: 'Release', revision: 5 }] })
  })
  const pending = access.load('project:one')
  host.invoke.mockImplementation(async (command: string) =>
    command === 'manifest.read'
      ? { ok: false, code: 'scope_denied', message: 'denied' }
      : command === 'suggestions.list'
        ? ok({ items: [] })
        : ok({ items: [] })
  )
  await access.load('project:one')
  expect(root.hidden).toBe(true)
  expect(root.textContent).not.toContain('Cache note')
  // The delayed earlier answer arrives last and must not bring privileged state back.
  resolveStale(ok({ manifest, agentManifest: [], default: null, overrides: [] }))
  await pending
  expect(root.hidden).toBe(true)
  expect(root.textContent).not.toContain('Cache note')
  expect(root.textContent).not.toContain('Release checklist')
})

it('clears synchronously when a scope change or error clears it mid-load', async () => {
  const { createAgentAccess } = await import('./agent-access.js')
  const access = createAgentAccess(panel, root)
  let resolveStale: (value: unknown) => void = () => {}
  const stale = new Promise<unknown>((resolve) => {
    resolveStale = resolve
  })
  host.invoke.mockImplementation(async (command: string) =>
    command === 'manifest.read'
      ? stale
      : command === 'suggestions.list'
        ? ok({ items: [suggestion] })
        : ok({ items: [] })
  )
  const pending = access.load('project:one')
  access.clear()
  expect(root.hidden).toBe(true)
  expect(root.childNodes).toHaveLength(0)
  resolveStale(ok({ manifest, agentManifest: [], default: null, overrides: [] }))
  await pending
  expect(root.hidden).toBe(true)
  expect(root.textContent).not.toContain('Cache note')
})

it('copies an accepted guidance suggestion for separate knowledge review, with its origin', async () => {
  const accepted = {
    ...suggestion,
    author: { kind: 'agent', name: 'trusted-local:runtime', via: 'local-runtime' },
    state: 'accepted',
    decidedAt: 2,
    decidedBy: 'owner',
    resultResourceIds: ['res_1'],
    payload: { ...suggestion.payload, retain: 'guidance', suggestedCollectionId: null }
  }
  const { createAgentAccess } = await import('./agent-access.js')
  const show = async (item: unknown) => {
    host.invoke.mockImplementation(async (command: string) =>
      command === 'suggestions.list'
        ? ok({ items: [item] })
        : command === 'manifest.read'
          ? ok({ manifest, agentManifest: [], default: null, overrides: [] })
          : command === 'suggestions.knowledgeCopy'
            ? ok({ text: 'server-copy-text' })
            : ok({ items: [] })
    )
    await createAgentAccess(panel, root).load('project:one')
  }
  await show(accepted)
  expect(root.textContent).toContain('accepted')
  expect(root.textContent).toContain('From: trusted-local:runtime (local runtime)')
  const copy = root.querySelector('button[data-control="copy-knowledge-review"]')
  if (!copy) {
    throw new Error('unreachable')
  }
  copy.dispatchEvent(new MouseEvent('click'))
  await vi.waitFor(() => expect(host.copyText).toHaveBeenCalledTimes(1))
  expect(host.copyText).toHaveBeenCalledWith('server-copy-text')
  expect(calls('suggestions.knowledgeCopy')[0]).toMatchObject({
    projectKey: 'project:one',
    id: 'sug_1',
    expectedRevision: 2,
    digest
  })
  expect(document.querySelector('#feedback')?.textContent).toBe('Copied.')

  // A refusal at click time copies nothing and says why, then refreshes the row away.
  host.copyText.mockClear()
  host.invoke.mockImplementation(async (command: string) =>
    command === 'suggestions.knowledgeCopy'
      ? { ok: false, code: 'people_only', message: 'refused' }
      : command === 'suggestions.list'
        ? ok({ items: [accepted] })
        : command === 'manifest.read'
          ? ok({ manifest, agentManifest: [], default: null, overrides: [] })
          : ok({ items: [] })
  )
  await createAgentAccess(panel, root).load('project:one')
  const refused = root.querySelector('button[data-control="copy-knowledge-review"]')
  if (!refused) {
    throw new Error('unreachable')
  }
  refused.dispatchEvent(new MouseEvent('click'))
  await vi.waitFor(() =>
    expect(document.querySelector('#feedback')?.textContent).toContain('Only people')
  )
  expect(host.copyText).not.toHaveBeenCalled()
  // A retained reference is not guidance: no knowledge-review copy is offered for it.
  await show({ ...accepted, payload: { ...accepted.payload, retain: 'reference' } })
  expect(root.querySelector('button[data-control="copy-knowledge-review"]')).toBeNull()
})

it('discards a delayed copy success after the panel cleared during the wait', async () => {
  const accepted = {
    ...suggestion,
    author: { kind: 'agent', name: 'trusted-local:runtime', via: 'local-runtime' },
    state: 'accepted',
    decidedAt: 2,
    decidedBy: 'owner',
    resultResourceIds: ['res_1'],
    payload: { ...suggestion.payload, retain: 'guidance', suggestedCollectionId: null }
  }
  const delayed = Promise.withResolvers()
  const { createAgentAccess } = await import('./agent-access.js')
  host.invoke.mockImplementation(async (command: string) =>
    command === 'suggestions.knowledgeCopy'
      ? delayed
      : command === 'suggestions.list'
        ? ok({ items: [accepted] })
        : command === 'manifest.read'
          ? ok({ manifest, agentManifest: [], default: null, overrides: [] })
          : ok({ items: [] })
  )
  const access = createAgentAccess(panel, root)
  await access.load('project:one')
  const copy = root.querySelector('button[data-control="copy-knowledge-review"]')
  if (!copy) {
    throw new Error('unreachable')
  }
  copy.dispatchEvent(new MouseEvent('click'))
  access.clear()
  delayed.resolve(ok({ text: 'late-copy-text' }))
  await delayed.promise
  await Promise.resolve()
  await Promise.resolve()
  expect(host.copyText).not.toHaveBeenCalled()
  expect(document.querySelector('#feedback')?.textContent ?? '').not.toContain('Copied.')
})
