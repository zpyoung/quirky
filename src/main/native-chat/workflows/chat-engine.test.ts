import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/plugin-manifest'
import { chatTransition, chatView } from '../../../shared/plugins/chat-workflow'
import {
  WorkflowActParams,
  WorkflowReadParams
} from '../../../shared/rpc-contract/agent-session-workflow-params'
import type { PluginChatRegistry } from '../../plugins/plugin-chat-registry'
import { ChatEngine, type ChatRequest, type ChatPorts, type ChatAuthority } from './chat-engine'
import { ChatRecords } from './chat-records'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
const owner: ChatAuthority = { actor: 'owner', verify: () => {} }
const start: ChatRequest = {
  pluginKey: 'lab.check-in',
  workflowId: 'pulse',
  sessionId: 'codex_chat',
  fence: 1,
  generation: 'one',
  operationId: 'begin',
  expectedRevision: 0,
  stepId: null,
  event: { kind: 'start', text: 'Daily' }
}
const answer: ChatRequest = {
  ...start,
  operationId: 'phone',
  expectedRevision: 1,
  stepId: 'status',
  event: { kind: 'action', id: 'send', values: { update: 'OK' } }
}
const manifest = pluginManifestSchema.parse({
  pluginApi: 2,
  manifestVersion: 1,
  id: 'check-in',
  publisher: 'lab',
  name: 'Status',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  main: 'worker.mjs',
  capabilities: ['chat:context', 'chat:render', 'chat:effects'].map((kind) => ({ kind })),
  requires: { commands: 1, 'chat.workflows': 1 },
  contributes: {
    chatWorkflows: [
      {
        id: 'pulse',
        handler: 'pulse.update',
        slashCommand: 'check-in',
        title: 'Check in',
        surfaces: ['composer', 'transcript'],
        schemaVersion: 1,
        tools: [{ id: 'note', description: 'Status note', input: 'text' }]
      }
    ]
  }
})
const view = {
  version: 1,
  title: 'Check in',
  stepId: 'status',
  blocks: [
    {
      id: 'update',
      artifact: { id: 'report', format: 'markdown' },
      fields: [{ id: 'update', kind: 'text', label: 'Status', required: true }],
      actions: [
        { id: 'send', label: 'Send', submit: true },
        { id: 'approve', label: 'Approve report', confirm: 'authorize' },
        { id: 'open', label: 'Open', confirm: 'launch' }
      ]
    }
  ]
}
function output(effects: unknown[], policy = 'restricted') {
  return chatTransition.parse({
    version: 1,
    state: { team: 'test' },
    instructions: { version: 'v1', text: 'Summarize the update.' },
    view,
    effects,
    policy
  })
}
async function setup(withPanel = false) {
  const root = await mkdtemp(join(tmpdir(), 'chat-record-'))
  roots.push(root)
  const route = {
    pluginKey: start.pluginKey,
    generation: 'one',
    revision: 'a',
    workflow: manifest.contributes.chatWorkflows![0]!
  }
  const binding = {
    route,
    source: 'dev.original',
    plugin: {
      manifest: withPanel
        ? { ...manifest, workflowPanels: [{ workflowId: 'pulse', entry: 'workflow.html' }] }
        : manifest,
      rootDir: root,
      pluginKey: start.pluginKey,
      isDev: true,
      consentFingerprint: 'consent',
      contentHash: null
    }
  }
  const resolve = vi.fn(() => binding)
  const readPanel = vi.fn(async (): Promise<string | null> => null)
  const transition = vi.fn<PluginChatRegistry['transition']>(async () =>
    output([{ kind: 'turn', text: 'Request an update.' }])
  )
  const turn = vi.fn<ChatPorts['turn']>(async () => {})
  const ports: ChatPorts = {
    registry: () => ({ resolve, readPanel, transition }),
    serialize: (_session, fn) => fn(),
    context: async () => ({
      project: 'repo',
      workspaceId: 'repo:one',
      workspace: 'git',
      provider: 'codex',
      skills: [],
      fence: 1
    }),
    check: () => {},
    preferences: async () => ({ values: {}, locale: 'en' }),
    policy: async () => {},
    publish: async () => {},
    turn,
    restart: async () => {}
  }
  const reopen = () => new ChatEngine(new ChatRecords(root), ports)
  return { engine: reopen(), reopen, route, binding, transition, turn, ports, resolve, readPanel }
}

async function openPanel() {
  const setupResult = await setup(true)
  const { engine, route, transition } = setupResult
  const form = chatView.parse({
    ...view,
    blocks: [
      {
        id: 'pick',
        fields: [
          {
            id: 'selection',
            label: 'Selection',
            kind: 'single',
            required: true,
            choices: [{ id: 'green', label: 'Green' }]
          }
        ]
      },
      { id: 'apply', actions: [{ id: 'apply', label: 'Apply', submit: true }] },
      ...view.blocks,
      {
        id: 'notes',
        fields: [{ id: 'notes', label: 'Notes', kind: 'text', initial: 'Default note' }]
      }
    ]
  })
  transition.mockResolvedValueOnce({ ...output([]), view: form })
  await engine.dispatch(start, owner)
  const record = (await engine.records.read(start.sessionId))!
  const request: ChatRequest = {
    ...answer,
    instanceId: record.id,
    panelRevision: route.revision,
    event: { kind: 'action', id: 'apply', values: {} }
  }
  return { ...setupResult, request, record }
}

it('opts in to a panel document without taking native controls offline if verification fails', async () => {
  const { engine, readPanel, record } = await openPanel()
  readPanel.mockResolvedValueOnce('<main>Workflow controls</main>')
  expect(await engine.snapshot(start.sessionId)).not.toHaveProperty('panel')
  expect(readPanel).not.toHaveBeenCalled()

  const snapshot = await engine.snapshot(start.sessionId, true)
  expect(snapshot).toMatchObject({
    active: true,
    suspended: false,
    panel: { html: expect.stringContaining('<main>Workflow controls</main>') }
  })

  readPanel.mockRejectedValueOnce(new Error('Asset changed'))
  const fallback = await engine.snapshot(start.sessionId, true)
  expect(fallback).toMatchObject({ active: true, suspended: false })
  expect(fallback).not.toHaveProperty('panel')

  record.policy = 'finished'
  await engine.records.write(record, () => {})
  expect(await engine.snapshot(start.sessionId, true)).not.toHaveProperty('panel')
  expect(readPanel).toHaveBeenCalledTimes(2)
})

it('omits a panel that would push an otherwise valid snapshot over its wire budget', async () => {
  const { engine, readPanel } = await openPanel()
  const native = await engine.snapshot(start.sessionId)
  const html = `<main>${'"'.repeat(16000)}</main>`
  readPanel.mockResolvedValue(html)
  const withPanel = await engine.snapshot(start.sessionId, true)
  const nativeBytes = Buffer.byteLength(JSON.stringify(native))
  const budget = nativeBytes + Buffer.byteLength(html) * 2
  expect(await engine.snapshot(start.sessionId, true, budget)).toEqual(native)
  expect(await engine.snapshot(start.sessionId, true, budget + 8192)).toEqual(withPanel)
})

it('withholds panel bytes if approval, revision, or the session fence changes during loading', async () => {
  const { engine, readPanel, resolve, route, ports } = await openPanel()
  const check = ports.check
  readPanel.mockImplementationOnce(async () => {
    ports.check = () => {
      throw new Error('stale_session')
    }
    return '<main>Old panel</main>'
  })
  expect(await engine.snapshot(start.sessionId, true)).toMatchObject({ suspended: true })
  ports.check = check

  readPanel.mockImplementationOnce(async () => {
    route.revision = 'new-build'
    return '<main>Old panel</main>'
  })
  expect(await engine.snapshot(start.sessionId, true)).toMatchObject({ suspended: true })

  readPanel.mockImplementationOnce(async () => {
    resolve.mockImplementation(() => {
      throw new Error('scope_denied')
    })
    return '<main>Revoked panel</main>'
  })
  const snapshot = await engine.snapshot(start.sessionId, true)
  expect(snapshot).toMatchObject({ suspended: true })
  expect(snapshot).not.toHaveProperty('panel')
})

it('merges panel draft deltas and submits the full form without accepting other groups’ fields', async () => {
  const { engine, request, transition } = await openPanel()
  await engine.dispatch(
    { ...answer, event: { kind: 'draft', values: { update: 'Native input' } } },
    owner
  )
  const draft: ChatRequest = {
    ...request,
    event: { kind: 'draft', values: { selection: 'green', notes: 'Another group note' } }
  }
  await expect(
    engine.dispatch({ ...draft, event: { kind: 'draft', values: { update: 'Forged' } } }, owner)
  ).rejects.toThrow('workflow panel field')
  await expect(
    engine.dispatch({ ...draft, event: { kind: 'draft', values: { selection: 'forged' } } }, owner)
  ).rejects.toThrow('Invalid workflow selection')
  await engine.dispatch(draft, owner)
  await expect(
    engine.dispatch(
      { ...request, event: { kind: 'action', id: 'apply', values: { notes: 'Forged' } } },
      owner
    )
  ).rejects.toThrow('workflow panel field')
  await engine.dispatch(request, owner)
  expect(transition.mock.calls.at(-1)?.[2].event).toEqual({
    kind: 'action',
    id: 'apply',
    values: { selection: 'green', notes: 'Another group note', update: 'Native input' }
  })
})

it('refuses native controls, privileged events, and stale or inactive panel bindings', async () => {
  const { engine, request, record, transition } = await openPanel()
  for (const id of ['send', 'approve', 'open', 'not-published']) {
    await expect(
      engine.dispatch({ ...request, event: { kind: 'action', id, values: {} } }, owner)
    ).rejects.toThrow('workflow panel action')
  }
  await expect(engine.dispatch({ ...request, confirmed: true }, owner)).rejects.toThrow(
    'scope_denied'
  )
  await expect(engine.dispatch({ ...request, event: { kind: 'resume' } }, owner)).rejects.toThrow(
    'scope_denied'
  )
  await expect(engine.reconcile(request, owner)).rejects.toThrow('scope_denied')
  await expect(
    engine.dispatch({ ...request, instanceId: '11111111-1111-4111-8111-111111111111' }, owner)
  ).rejects.toThrow('stale_step')
  await expect(engine.dispatch({ ...request, expectedRevision: 2 }, owner)).rejects.toThrow(
    'stale_step'
  )
  await expect(engine.dispatch({ ...request, panelRevision: 'old-build' }, owner)).rejects.toThrow(
    'stale_generation'
  )
  record.receipts[0]!.state = 'pending'
  await engine.records.write(record, () => {})
  await expect(engine.dispatch(request, owner)).rejects.toThrow('outcome_unknown')
  record.receipts[0]!.state = 'complete'
  for (const policy of ['paused', 'finished'] as const) {
    record.policy = policy
    await engine.records.write(record, () => {})
    await expect(engine.dispatch(request, owner)).rejects.toThrow('stale_step')
  }
  expect(transition).toHaveBeenCalledOnce()
})

it('rechecks the panel build even when a draft waits for the commit queue', async () => {
  const { engine, request, route, ports } = await openPanel()
  ports.serialize = async (_id, fn) => {
    route.revision = 'new-build'
    return fn()
  }
  await expect(
    engine.dispatch({ ...request, event: { kind: 'draft', values: { selection: 'green' } } }, owner)
  ).rejects.toThrow('stale_generation')
  expect((await engine.snapshot(start.sessionId))?.suspended).toBe(false)
  expect((await engine.records.read(start.sessionId))?.draft).toEqual({})
})

it('accepts legacy workflow calls but does not strip a partial panel binding', () => {
  const { fence, sessionId, operationId, ...act } = answer
  const params = {
    ...act,
    envelope: {
      sessionId,
      clientOperationId: operationId,
      expectedRuntimeFence: fence,
      payloadFingerprint: 'a'.repeat(64)
    }
  }
  const instanceId = '11111111-1111-4111-8111-111111111111'
  expect(WorkflowActParams.safeParse(params).success).toBe(true)
  expect(WorkflowActParams.safeParse({ ...params, instanceId }).success).toBe(false)
  expect(WorkflowActParams.safeParse({ ...params, panelRevision: 'build' }).success).toBe(false)
  expect(WorkflowActParams.parse({ ...params, instanceId, panelRevision: 'build' })).toMatchObject({
    instanceId,
    panelRevision: 'build'
  })
  expect(WorkflowReadParams.parse({ sessionId, includePanel: true }).includePanel).toBe(true)
})

it('survives restart and serializes competing owner answers across generation changes', async () => {
  const { engine, route, turn, reopen, transition } = await setup()
  await engine.dispatch(start, owner)
  const values = { update: 'unfinished' }
  await engine.dispatch(
    { ...answer, operationId: 'draft', event: { kind: 'draft', values } },
    owner
  )
  route.generation = 'two'
  const next = reopen()
  expect((await next.read(start.sessionId))?.record.draft).toEqual(values)
  await expect(next.dispatch(answer, owner)).rejects.toThrow('stale_generation')
  const current = { ...answer, generation: 'two' }
  const results = await Promise.allSettled([
    next.dispatch(current, owner),
    next.dispatch({ ...current, operationId: 'desktop' }, owner)
  ])
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  await next.dispatch(current, owner)
  expect(transition).toHaveBeenCalledTimes(2)
  expect(turn).toHaveBeenCalledTimes(2)
  expect(turn.mock.calls[0]![2]).toContain('Summarize')
  expect(turn.mock.calls[1]![2]).not.toContain('Summarize')
})

it('rechecks revocation and the session fence inside the commit queue', async () => {
  const { engine, ports, binding, turn } = await setup()
  await engine.dispatch(start, owner)
  ports.serialize = async (_session, fn) => {
    binding.source = 'dev.changed'
    return fn()
  }
  await expect(engine.dispatch(answer, owner)).rejects.toThrow('stale_generation')
  binding.source = 'dev.original'
  ports.serialize = async (_session, fn) => {
    ports.check = () => {
      throw new Error('stale fence')
    }
    return fn()
  }
  await expect(engine.dispatch(answer, owner)).rejects.toThrow('stale fence')
  expect(turn).toHaveBeenCalledOnce()
  expect((await engine.records.read(start.sessionId))?.revision).toBe(1)
})

it('reuses the queued turn receipt across a lost acknowledgement and rejects changed payloads', async () => {
  const { engine, reopen, turn, transition, route } = await setup()
  turn.mockRejectedValueOnce(new Error('lost'))
  await expect(engine.dispatch(start, owner)).rejects.toThrow('lost')
  await expect(
    reopen().dispatch({ ...start, event: { kind: 'start', text: 'Other' } }, owner)
  ).rejects.toThrow('operation_conflict')
  route.generation = 'replacement'
  await reopen().dispatch({ ...start, generation: route.generation }, owner)
  expect(turn.mock.calls[0]!.slice(1)).toEqual(turn.mock.calls[1]!.slice(1))
  expect(transition).toHaveBeenCalledOnce()
})

it('requires explicit review, rejects agent answers and reconciles an uncertain worktree launch once', async () => {
  const { engine, transition, reopen } = await setup()
  transition.mockResolvedValueOnce(
    output([{ kind: 'store', id: 'report', format: 'markdown', content: '# Update' }])
  )
  await engine.dispatch(start, owner)
  await expect(engine.dispatch(answer, { ...owner, actor: 'agent' })).rejects.toThrow(
    'scope_denied'
  )
  const review: ChatRequest = { ...answer, event: { kind: 'action', id: 'approve', values: {} } }
  await expect(engine.dispatch(review, owner)).rejects.toThrow('confirmation')
  const effect = {
    kind: 'launch',
    artifact: 'report',
    target: 'worktree',
    prompt: 'Read the report'
  }
  transition.mockResolvedValueOnce(output([effect], 'finished'))
  const launch = vi.fn(async () => {
    throw new Error('lost')
  })
  const open: ChatRequest = {
    ...answer,
    operationId: 'open',
    confirmed: true,
    event: { kind: 'action', id: 'open', values: {} }
  }
  await expect(engine.dispatch(open, { ...owner, launch })).rejects.toThrow('Unapproved')
  transition.mockResolvedValueOnce(output([]))
  await engine.dispatch({ ...review, confirmed: true }, owner)
  transition.mockResolvedValueOnce(output([effect], 'finished'))
  const confirmed = { ...open, expectedRevision: 2 }
  await expect(engine.dispatch(confirmed, { ...owner, launch })).rejects.toThrow('lost')
  await expect(reopen().dispatch(confirmed, { ...owner, launch })).rejects.toThrow(
    'outcome_unknown'
  )
  await reopen().dispatch(confirmed, { ...owner, launch, reconcile: () => true })
  expect(launch).toHaveBeenCalledOnce()
})

it('restores a draft displaced by a tool confirmation and reissues instructions after an agent switch', async () => {
  const { engine, transition, turn, ports, reopen } = await setup()
  await engine.dispatch(start, owner)
  await engine.dispatch(
    { ...answer, event: { kind: 'draft', values: { update: 'working' } } },
    owner
  )
  const interrupt = output([])
  interrupt.view.stepId = 'verify'
  transition.mockResolvedValueOnce(interrupt)
  await engine.dispatch(
    { ...answer, operationId: 'confirm', event: { kind: 'tool', id: 'note', input: 'confirm?' } },
    { actor: 'agent', verify: () => {} }
  )
  const back = output([])
  transition.mockResolvedValueOnce(back)
  await reopen().dispatch({ ...answer, expectedRevision: 2, stepId: 'verify' }, owner)
  expect((await engine.read(start.sessionId))?.record.draft).toEqual({ update: 'working' })
  const old = await ports.context(start.sessionId)
  ports.context = async () => ({ ...old, provider: 'claude', priorMode: 'plan', fence: 2 })
  transition.mockResolvedValueOnce(
    output([{ kind: 'restart' }, { kind: 'turn', text: 'Resume status.' }])
  )
  await reopen().dispatch(
    {
      ...answer,
      expectedRevision: 3,
      operationId: 'continue',
      event: { kind: 'resume' },
      fence: 2
    },
    owner
  )
  expect(turn.mock.calls.at(-1)?.[2]).toContain('Summarize the update.')
  expect((await engine.read(start.sessionId))?.record.priorMode).toBe('plan')
})

it('rejects project changes and incompatible schemas without touching the pending session', async () => {
  const { ports, engine, route, turn } = await setup()
  await engine.dispatch(start, owner)
  const before = await engine.records.read(start.sessionId)
  const original = ports.context
  ports.context = async (id) => ({ ...(await original(id)), project: 'unrelated' })
  await expect(engine.dispatch(answer, owner)).rejects.toThrow('scope_denied')
  ports.context = original
  route.workflow = { ...route.workflow, schemaVersion: 2 }
  await expect(engine.dispatch(answer, owner)).rejects.toThrow('scope_denied')
  expect(await engine.records.read(start.sessionId)).toEqual(before)
  expect(turn).toHaveBeenCalledOnce()
})

it('acknowledges an admitted turn even if starting the provider moved the lease', async () => {
  const { engine, ports, turn, transition } = await setup()
  const original = await ports.context(start.sessionId)
  let fence = 1
  ports.context = async () => ({ ...original, fence })
  ports.check = (_id, binding) => {
    if (binding.fence !== fence) {
      throw new Error('stale_session')
    }
  }
  turn.mockImplementationOnce(async () => {
    fence++
  })
  await engine.dispatch(start, owner)
  expect((await engine.records.read(start.sessionId))?.receipts.at(-1)?.state).toBe('complete')
  transition.mockResolvedValueOnce(output([]))
  await engine.dispatch(
    {
      ...answer,
      operationId: 'note',
      fence,
      event: { kind: 'tool', id: 'note', input: 'available' }
    },
    { actor: 'agent', verify: () => {} }
  )
  expect(turn).toHaveBeenCalledOnce()
})

it('allows owner recovery of only the current committed operation', async () => {
  const { engine, turn, transition, reopen } = await setup()
  turn.mockRejectedValueOnce(new Error('no reply'))
  await expect(engine.dispatch(start, owner)).rejects.toThrow('no reply')
  const recovery = { ...start, expectedRevision: 1, stepId: 'status' }
  await expect(
    reopen().reconcile({ ...recovery, operationId: 'unrelated' }, owner)
  ).rejects.toThrow('stale_step')
  await reopen().reconcile(recovery, owner)
  await reopen().reconcile(recovery, owner)
  expect(transition).toHaveBeenCalledOnce()
  expect(turn).toHaveBeenCalledTimes(2)
  expect(turn.mock.calls[0]![1]).toBe(turn.mock.calls[1]![1])
})

it('keeps the instructions for an in-flight tool and adopts the new version once on answer', async () => {
  const { engine, transition, route, turn, reopen } = await setup()
  const opening = output([{ kind: 'turn', text: 'Opening.' }])
  opening.view.stepId = null
  opening.view.blocks = []
  transition.mockResolvedValueOnce(opening)
  await engine.dispatch(start, owner)
  route.generation = 'two'
  route.revision = 'b'
  const replacement = { version: 'v2', text: 'Use the new short form.' }
  transition.mockResolvedValueOnce({ ...output([]), instructions: replacement })
  await reopen().dispatch(
    {
      ...answer,
      stepId: null,
      generation: route.generation,
      operationId: 'tool',
      event: { kind: 'tool', id: 'note', input: 'First question' }
    },
    { actor: 'agent', verify: () => {} }
  )
  expect((await engine.read(start.sessionId))?.record).toMatchObject({
    instructions: opening.instructions,
    codeRevision: 'a',
    revision: 2
  })
  const next = output([{ kind: 'turn', text: 'Sent.' }])
  next.view.stepId = null
  next.instructions = replacement
  transition.mockResolvedValueOnce(next)
  const request = { ...answer, expectedRevision: 2, generation: route.generation }
  await reopen().dispatch(request, owner)
  await reopen().dispatch(request, owner)
  expect(turn.mock.calls.map((call) => call[2])).toEqual([
    [opening.instructions.text, 'Opening.'].join('\n\n'),
    [replacement.text, 'Sent.'].join('\n\n')
  ])
})

it('answers ordinary permission requests synchronously once acquired and tracks committed restrictions', async () => {
  const { engine, reopen } = await setup()
  const { sessionId } = start
  expect(await engine.records.restricted(sessionId)).toBe(false)
  expect(engine.records.restricted(sessionId)).toBe(false)
  await engine.dispatch(start, owner)
  expect(engine.records.restricted(sessionId)).toBe(true)
  const restored = reopen().records
  expect(await restored.restricted(sessionId)).toBe(true)
  const current = await restored.read(sessionId)
  if (!current) {
    throw new Error('Missing check-in')
  }
  current.policy = 'finished'
  await restored.write(current, () => {})
  expect(restored.restricted(sessionId)).toBe(false)
})

it('does not invalidate an open review when a provider finishes with reordered JSON keys', async () => {
  const { engine, transition, turn } = await setup()
  transition.mockResolvedValueOnce({ ...output([]), state: { team: 'dev', open: true } })
  await engine.dispatch(start, owner)
  transition.mockResolvedValueOnce({ ...output([]), state: { open: true, team: 'dev' } })
  await engine.dispatch(
    {
      ...answer,
      operationId: 'settle',
      event: { kind: 'settled', outcome: 'success', changed: false }
    },
    { actor: 'host', verify: () => {} }
  )
  expect((await engine.read(start.sessionId))?.record.revision).toBe(1)
  await engine.dispatch(answer, owner)
  expect(turn).toHaveBeenCalledOnce()
})
