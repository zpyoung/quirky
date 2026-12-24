import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, vi } from 'vitest'
import { z } from 'zod'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'
import plugin from '../worker'

// packed plugin tests cannot import the host's CLI parser.
export const toolResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.json() }),
  z.object({ ok: z.literal(false), code: z.string(), message: z.string() })
])

const manifest = JSON.parse(
  readFileSync(new URL('../../quirky-plugin.json', import.meta.url), 'utf8')
)
const commands = [
  ...manifest.contributes.commands.map((command: { id: string }) => command.id),
  ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler)
]

const cleanups: (() => void)[] = []
afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

export async function fixture(projectKey = 'folder:digest') {
  const dir = mkdtempSync(join(tmpdir(), 'workstream-answers-'))
  const db = new WorkstreamsDb(join(dir, 'workstreams.db'))
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const created = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create',
    projectKey,
    name: 'Compare weeks',
    liaisonEnabled: false,
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error('Could not create test workstream')
  }
  const ws = created.workstream
  ws.orchestratorSessionId = 'remote-coordinator'
  ws.ownerHostId = 'ssh:builder'
  ws.sessions.push({
    sessionId: 'remote-coordinator',
    role: 'orchestrator',
    memberKey: null,
    hostId: 'ssh:builder',
    agent: 'claude',
    model: null,
    startedAt: new Date(0).toISOString(),
    stoppedAt: null
  })
  db.updateWorkstreamCas(ws, ws.revision)
  const submit = vi.fn<Context['ownerApprovals']['submit']>(async (input) => {
    z.string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
      .parse(input.operationId)
    return {
      status: 'pending',
      approvalId: `approval:${input.correlationId}`,
      correlationId: input.correlationId
    }
  })
  const withdraw = vi.fn<Context['ownerApprovals']['withdraw']>(async () => ({ withdrawn: true }))
  const changes = vi.fn<Context['ownerApprovals']['changes']>(async () => ({
    items: [],
    cursor: null
  }))
  const send = vi.fn<Context['sessions']['send']>(async () => ({ status: 'sent' }))
  const checkpoint = vi.fn(async (_input: { checkpoint: unknown; dueAt?: number }) => ({}))
  // SAFETY: these commands use only the scoped ports supplied by this fixture.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    projects: { catalog: async () => ({ approved: [projectKey] }) },
    profile: { directory: async () => ({ path: dir, generation: 'test' }) },
    ownerApprovals: { submit, withdraw, changes },
    sessions: { send },
    jobs: { checkpoint }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, commands)
  const call = async (name: string, input: Record<string, unknown>) =>
    toolResult.parse(
      await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input })
    )
  const request = async (question = 'What should the week page compare?', operationId?: string) => {
    const result = await call('workstreams_decision_request', {
      id: ws.id,
      operationId,
      question,
      options: [{ id: 'counts', label: 'Change counts, total and per repo' }]
    })
    return z.object({ value: z.object({ decision: z.object({ id: z.string() }) }) }).parse(result)
      .value.decision.id
  }
  const tick = () =>
    invoke('job.tick', context, {
      lease: { jobId: 'approval-sync', token: 'lease' },
      job: { checkpoint: checkpoint.mock.lastCall?.[0]?.checkpoint ?? null }
    })
  return {
    db,
    ws,
    projectKey,
    context,
    call,
    invoke,
    request,
    tick,
    submit,
    withdraw,
    changes,
    send,
    checkpoint
  }
}
