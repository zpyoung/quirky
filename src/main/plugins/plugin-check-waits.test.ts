import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { assessCheckResult } from '../../packages/plugin-sdk/check-results'
import { checkStatusResult } from '../../shared/plugins/plugin-check-contract'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { ObservedCheck } from './plugin-check-identity'
import { CheckWaitReconciler, type CheckRunsPort } from './plugin-check-reconciler'
import { authorizeSource } from './plugin-source-identity'
import { workflowIdentity } from './plugin-workflow-identity'
import { jobClaim, PluginWorkflowStore } from './plugin-workflow-store'

const PROJECT = 'project:service'
const WORKSPACE = 'worktree:tree-1'
const HEAD = 'a'.repeat(40)
const PUSHED = 'b'.repeat(40)
const SECOND = 1000
const MINUTE = 60 * SECOND

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'checks',
  publisher: 'lab',
  name: 'Checks',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  pluginApi: 2,
  main: 'worker.mjs',
  requires: {
    commands: 1,
    jobs: 1,
    'jobs.waits': 1,
    checks: 1,
    projects: 1,
    pullRequests: 1,
    invocation: 1
  },
  capabilities: [{ kind: 'jobs:own' }, { kind: 'projects:read' }, { kind: 'pullRequests:read' }],
  contributes: {
    commands: [{ id: 'resume', title: 'Resume' }],
    jobs: [{ id: 'resume', version: 1, command: 'resume' }]
  }
})
const { checks: _checks, ...requires } = manifest.requires ?? {}
const withoutChecks = { ...manifest, requires }

/**
 * Two engines that keep their tasks differently: Pi-Bolt runs one job for a whole task, Pi Durable
 * one job for each step of a run. Neither needs an import from the other or from the host.
 */
const PI_BOLT = {
  pluginKey: 'lab.pi-bolt',
  task: { id: 'bolt:task-7', generation: 1 },
  wait: { projectKey: PROJECT, operationId: 'bolt:task-7', occurrence: 'verify', attempt: 1 }
}
const PI_DURABLE = {
  pluginKey: 'lab.pi-durable',
  task: { id: 'durable:run-3', generation: 4 },
  wait: { projectKey: PROJECT, operationId: 'durable:run-3:step-2', occurrence: 'ci', attempt: 2 }
}
type Engine = typeof PI_BOLT

let now = 0
let directory = ''
let store: PluginWorkflowStore
let checks: CheckWaitReconciler
let workspace: Awaited<ReturnType<CheckRunsPort['readWorkspace']>>
let job: ObservedCheck
let otherJobs: ObservedCheck[]
let outage: boolean
let providerReads: number
let workspaceReads: number
let followers: ReturnType<typeof follower>[]

const port: CheckRunsPort = {
  readWorkspace: async () => {
    workspaceReads += 1
    return workspace
  },
  findCheck: async (repoId) =>
    outage
      ? Promise.reject(new Error('offline'))
      : {
          state: 'found',
          run: {
            repoId,
            provider: 'github-actions',
            repository: 'github.com/acme/service',
            runId: '900'
          },
          seen: job
        },
  readRun: async () => {
    providerReads += 1
    if (outage) {
      throw new Error('offline')
    }
    return { state: 'read', checks: [job, ...otherJobs] }
  }
}

function open() {
  store = new PluginWorkflowStore(directory, undefined, () => now)
  checks = new CheckWaitReconciler(
    async (identity, method, input) => store.run(identity, method, input),
    port,
    async () => ({
      projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['repo-1'] }],
      groups: [],
      folders: [],
      repos: [{ id: 'repo-1', projectGroupId: null }],
      worktrees: [{ id: 'tree-1', repoId: 'repo-1', projectId: 'service' }]
    })
  )
}

function follower(engine: Engine, projects = [PROJECT], declared = manifest) {
  const plugin = authorizeSource(
    {
      pluginKey: engine.pluginKey,
      manifest: declared,
      rootDir: '/plugin',
      isDev: false,
      contentHash: null,
      consentFingerprint: ''
    },
    '/origin',
    { projectGrants: { [engine.pluginKey]: projects } }
  )
  if ('error' in plugin || !plugin.projectId) {
    throw new Error('Expected an authorized plugin')
  }
  return {
    plugin,
    identity: workflowIdentity(plugin, plugin.projectId, crypto.randomUUID())
  }
}

beforeEach(() => {
  now = 1_800_000_000_000
  directory = mkdtempSync(join(tmpdir(), 'quirky-check-waits-'))
  workspace = { state: 'git', head: HEAD, clean: true, published: HEAD }
  job = { id: '71', name: 'verify', attempt: 1, revision: HEAD, status: 'pending', reason: null }
  otherJobs = []
  outage = false
  providerReads = 0
  workspaceReads = 0
  followers = []
  open()
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

/** Starts the engine's job and parks it on the check. */
async function follow(engine: Engine, overrides: Record<string, unknown> = {}) {
  const who = followers.find((f) => f.plugin.pluginKey === engine.pluginKey) ?? follower(engine)
  if (!followers.includes(who)) {
    followers.push(who)
  }
  store.run(who.identity, 'jobs.enqueue', {
    handler: 'resume',
    version: 1,
    operationId: `${engine.wait.operationId}:${engine.task.generation}`,
    checkpoint: null,
    dueAt: 0
  })
  const started = jobClaim.parse(store.run(who.identity, 'claim', {}))
  const answer = await checks.wait(
    who,
    {
      lease: started?.lease,
      checkpoint: { step: 'waiting' },
      wait: engine.wait,
      task: engine.task,
      workspaceId: WORKSPACE,
      check: 'verify',
      revision: HEAD,
      budget: { expiresAt: now + 60 * MINUTE, reads: 20 },
      ...overrides
    },
    () => {}
  )
  return { who, answer }
}

type Who = ReturnType<typeof follower>
const status = (who: Who, engine: Engine) =>
  checkStatusResult.parse(store.run(who.identity, 'checks.status', engine.wait))
const control = (who: Who, engine: Engine, state: string, generation = engine.task.generation) =>
  store.run(who.identity, 'checks.control', {
    projectKey: PROJECT,
    task: { ...engine.task, generation },
    state
  })
const claim = (who: Who) => jobClaim.parse(store.run(who.identity, 'claim', {}))

/** Runs the scheduler for a while; returns every wake handed out, finishing each job. */
async function run(who: Who, duration = 2 * MINUTE) {
  const wakes: unknown[] = []
  for (const end = now + duration; now < end; now += 2 * SECOND) {
    await checks.pass(followers)
    const next = claim(who)
    if (next) {
      wakes.push(next.wake)
      store.run(who.identity, 'jobs.checkpoint', {
        lease: next.lease,
        checkpoint: null,
        status: 'done'
      })
    }
  }
  return wakes
}

/** The host stops and starts again with nothing kept in memory. */
function restart() {
  store.close()
  followers = [PI_BOLT, PI_DURABLE]
    .filter((engine) => followers.some((f) => f.plugin.pluginKey === engine.pluginKey))
    .map((engine) => follower(engine))
  open()
}

/** Stops with the evidence saved and nothing woken yet. */
async function saveEvidence(who: Who) {
  job = { ...job, status: 'passed' }
  await checks.pass(followers)
  expect(status(who, PI_BOLT)?.state).toBe('evidence')
  expect(claim(who)).toBeNull()
}

it('wakes once with the host-read result, however often the run is read', async () => {
  const { who, answer } = await follow(PI_BOLT)
  expect(answer).toMatchObject({ state: 'waiting', job: { status: 'paused' } })
  expect(await run(who)).toEqual([])

  job = { ...job, status: 'passed' }
  const [wake, ...repeats] = await run(who)
  job = { ...job, status: 'failed' }
  repeats.push(...(await run(who, 10 * MINUTE)))

  expect(repeats).toEqual([])
  expect(wake).toMatchObject({
    kind: 'signal',
    key: PI_BOLT.wait,
    signal: { name: 'checks.result', version: 1 },
    payload: { task: PI_BOLT.task, run: { id: '900', attempt: 1 }, result: { status: 'passed' } }
  })
  expect(status(who, PI_BOLT)?.state).toBe('delivered')
})

describe('a pass that no longer matches', () => {
  it('ends the wait when a newer attempt of the same run is seen first', async () => {
    const { who } = await follow(PI_BOLT)
    otherJobs = [{ ...job, id: '72', attempt: 2 }]
    await run(who)
    otherJobs = []
    job = { ...job, status: 'passed' }
    expect(await run(who)).toEqual([])
    expect(status(who, PI_BOLT)).toMatchObject({ state: 'closed', reason: 'attempt_superseded' })
  })

  it.each([
    [
      'a force-push',
      { state: 'git' as const, head: HEAD, clean: true, published: PUSHED },
      'published_revision_changed'
    ],
    [
      'a new local commit',
      { state: 'git' as const, head: PUSHED, clean: true, published: HEAD },
      'input_changed'
    ],
    [
      'changed local files',
      { state: 'git' as const, head: HEAD, clean: false, published: HEAD },
      'uncommitted_changes'
    ]
  ])('resumes nothing after %s', async (_name, changed, reason) => {
    const { who } = await follow(PI_BOLT)
    await run(who)
    workspace = changed
    job = { ...job, status: 'passed' }
    expect(await run(who)).toEqual([])
    expect(status(who, PI_BOLT)).toMatchObject({ state: 'closed', reason })
    // Putting the files back does not revive the wait.
    workspace = { state: 'git', head: HEAD, clean: true, published: HEAD }
    expect(await run(who, 10 * MINUTE)).toEqual([])
  })

  it('resumes nothing when the run reports another revision', async () => {
    const { who } = await follow(PI_BOLT)
    job = { ...job, revision: PUSHED, status: 'passed' }
    expect(await run(who)).toEqual([])
    expect(status(who, PI_BOLT)?.state).toBe('closed')
  })
})

it('holds through a provider outage, spaces its reads out and then wakes once', async () => {
  const { who } = await follow(PI_BOLT)
  outage = true
  expect(await run(who, 20 * MINUTE)).toEqual([])
  expect(status(who, PI_BOLT)).toMatchObject({
    state: 'following',
    reason: 'provider_unavailable',
    result: null
  })
  expect(providerReads).toBeLessThan(8)
  outage = false
  job = { ...job, status: 'passed' }
  expect(await run(who, 20 * MINUTE)).toHaveLength(1)
})

it.each([
  ['the read budget', { expiresAt: 60 * MINUTE, reads: 2 }, 'read_budget_spent'],
  ['its time', { expiresAt: 3 * MINUTE, reads: 20 }, 'wait_expired']
])('ends without a wake once %s is spent', async (_name, { expiresAt, reads }, reason) => {
  const { who } = await follow(PI_BOLT, { budget: { expiresAt: now + expiresAt, reads } })
  await run(who, 10 * MINUTE)
  job = { ...job, status: 'passed' }
  expect(await run(who, 10 * MINUTE)).toEqual([])
  expect(status(who, PI_BOLT)).toMatchObject({ state: 'closed', reason })
})

describe('a restart', () => {
  it('delivers evidence saved before it exactly once', async () => {
    const { who } = await follow(PI_BOLT)
    await saveEvidence(who)
    restart()
    expect(await run(followers[0]!)).toHaveLength(1)
    restart()
    expect(await run(followers[0]!)).toEqual([])
  })

  it('moves to the job that registers the wait again after a grant change', async () => {
    const { who } = await follow(PI_BOLT)
    await saveEvidence(who)
    followers = [follower(PI_BOLT, ['project:other', PROJECT])]
    expect(await run(followers[0]!)).toEqual([])
    const { answer } = await follow(PI_BOLT)
    expect(answer).toMatchObject({ state: 'waiting' })
    expect(await run(followers[0]!)).toHaveLength(1)
  })

  it.each([['between evidence and wake'], ['between wake and claim']])(
    'reads the workspace again when files changed %s',
    async (point) => {
      const { who } = await follow(PI_BOLT)
      await saveEvidence(who)
      if (point === 'between wake and claim') {
        await checks.pass(followers)
        expect(status(who, PI_BOLT)?.state).toBe('delivered')
      }
      workspace = { state: 'git', head: HEAD, clean: false, published: HEAD }
      restart()
      now += 2 * MINUTE
      expect(claim(followers[0]!)).toBeNull()
      expect(await run(followers[0]!)).toEqual([])
      expect(status(followers[0]!, PI_BOLT)).toMatchObject({
        state: 'closed',
        reason: 'uncommitted_changes'
      })
    }
  )
})

describe('a held task', () => {
  it.each(['paused', 'over_budget'])('reads and wakes nothing while %s', async (state) => {
    const { who } = await follow(PI_BOLT)
    control(who, PI_BOLT, state)
    job = { ...job, status: 'passed' }
    restart()
    expect(await run(followers[0]!, 10 * MINUTE)).toEqual([])
    expect(providerReads).toBe(0)
    expect(status(followers[0]!, PI_BOLT)).toMatchObject({ state: 'following', reason: state })
    control(followers[0]!, PI_BOLT, 'active')
    expect(await run(followers[0]!)).toHaveLength(1)
  })

  it('reads old evidence again, so a rerun made during the pause ends the wait', async () => {
    const { who } = await follow(PI_BOLT)
    await saveEvidence(who)
    control(who, PI_BOLT, 'paused')
    now += 10 * MINUTE
    otherJobs = [{ ...job, id: '72', attempt: 2, status: 'pending' }]
    control(who, PI_BOLT, 'active')
    expect(await run(who)).toEqual([])
    expect(status(who, PI_BOLT)).toMatchObject({ state: 'closed', reason: 'attempt_superseded' })
  })

  it('stays held when a new controller waits before anyone resumes it', async () => {
    const { who } = await follow(PI_BOLT)
    control(who, PI_BOLT, 'paused')
    const next = { id: PI_BOLT.task.id, generation: 2 }
    const wait = { ...PI_BOLT.wait, attempt: 2 }
    await follow({ ...PI_BOLT, task: next, wait })
    job = { ...job, status: 'passed' }
    expect(await run(who)).toEqual([])
    control(who, PI_BOLT, 'active', 2)
    expect(await run(who)).toHaveLength(1)
  })

  it('keeps a wake that a pause overtook, and drops one that a stop overtook', async () => {
    const { who } = await follow(PI_BOLT)
    await saveEvidence(who)
    await checks.pass(followers)
    control(who, PI_BOLT, 'paused')
    expect(await run(who)).toEqual([])
    expect(control(who, PI_BOLT, 'stopped')).toEqual({ state: 'stopped', cancelled: 1 })
    expect(() => control(who, PI_BOLT, 'active')).toThrow('task_stopped')
    expect(await run(who)).toEqual([])
  })
})

it.each([
  ['failed', null],
  ['unavailable', 'infrastructure_no_runner'],
  ['canceled', null]
] as const)('reports a run that ended %s as that, not as a pass', async (ended, reason) => {
  const { who } = await follow(PI_BOLT)
  job = { ...job, status: ended, reason }
  expect(await run(who)).toMatchObject([{ payload: { result: { status: ended, reason } } }])
})

it('reads a run once for every wait on it, across plugins', async () => {
  await follow(PI_BOLT)
  await follow(PI_DURABLE)
  await follow({ ...PI_DURABLE, wait: { ...PI_DURABLE.wait, operationId: 'durable:run-3:step-9' } })
  await checks.pass(followers)
  expect(providerReads).toBe(1)
})

it("spends a wait's read budget on its own reads, not on those of a newer wait", async () => {
  const { who } = await follow(PI_BOLT, { budget: { expiresAt: now + 120 * MINUTE, reads: 5 } })
  now += 60 * MINUTE
  await run(who, 2 * SECOND)
  const other = await follow(PI_DURABLE)
  await run(other.who, 9 * MINUTE)
  expect(status(who, PI_BOLT)).toMatchObject({ state: 'following' })
  job = { ...job, status: 'passed' }
  expect(await run(who)).toHaveLength(1)
})

it.each([
  ['a read', 'following', () => (otherJobs = [{ ...job, id: '99', name: 'x'.repeat(2 ** 21) }])],
  [
    'a workspace check',
    'evidence',
    () => (workspace = { state: 'git', head: 'unreadable', clean: true, published: null })
  ]
] as const)('spaces out %s whose answer cannot be saved', async (_name, state, breakAnswer) => {
  const { who } = await follow(PI_BOLT)
  if (state === 'evidence') {
    await saveEvidence(who)
  }
  breakAnswer()
  providerReads = 0
  workspaceReads = 0
  expect(await run(who)).toEqual([])
  expect(providerReads + workspaceReads).toBeLessThan(6)
  expect(status(who, PI_BOLT)?.state).toBe(state)
})

it.each([
  ['a folder', { state: 'folder' as const }, 'folder_without_revision'],
  [
    'a workspace on an SSH host',
    { state: 'unavailable' as const, reason: 'peer_unsupported' },
    'remote_workspace'
  ],
  [
    'a revision nobody pushed',
    { state: 'git' as const, head: HEAD, clean: true, published: PUSHED },
    'revision_not_published'
  ]
])('leaves the job running and says why %s cannot be followed', async (_name, seen, reason) => {
  workspace = seen
  const { who, answer } = await follow(PI_BOLT)
  expect(answer).toEqual({ state: 'unsupported', reason })
  expect(status(who, PI_BOLT)).toBeNull()
})

it('refuses a check result that the plugin sends itself', async () => {
  const { who } = await follow(PI_BOLT)
  expect(() =>
    store.run(who.identity, 'jobs.signal', {
      ...PI_BOLT.wait,
      signal: { name: 'checks.result', version: 1 },
      payload: { result: { status: 'passed' } }
    })
  ).toThrow('scope_denied')
})

it('leaves the signal name free without checks@1, and never takes such a signal for a result', async () => {
  const before = follower(PI_BOLT, [PROJECT], withoutChecks)
  const signal = { name: 'checks.result', version: 1 }
  expect(
    store.run(before.identity, 'jobs.signal', { ...PI_BOLT.wait, signal, payload: { own: true } })
  ).toEqual({ state: 'stored' })

  const { who, answer } = await follow(PI_BOLT)
  expect(answer).toMatchObject({ state: 'waiting' })
  expect(claim(who)).toBeNull()
  job = { ...job, status: 'passed' }
  expect(await run(who)).toMatchObject([{ payload: { result: { status: 'passed' } } }])
})

describe('an update that no longer asks for checks@1', () => {
  const update = () => {
    followers = [follower(PI_BOLT, [PROJECT], withoutChecks)]
    return followers[0]!
  }

  it.each([
    ['is still queued', false],
    ['was cut off', true]
  ])('gets a wake that %s once the workspace is verified again', async (_name, taken) => {
    const { who } = await follow(PI_BOLT)
    await saveEvidence(who)
    await checks.pass(followers)
    if (taken) {
      expect(claim(who)?.wake).toBeDefined()
    }
    const updated = update()
    now += 10 * MINUTE
    expect(claim(updated)).toBeNull()
    expect(await run(updated)).toMatchObject([{ payload: { result: { status: 'passed' } } }])
  })

  it('has the check read no more, and the wait closes when its time is up', async () => {
    const { who } = await follow(PI_BOLT)
    const updated = update()
    job = { ...job, status: 'passed' }
    expect(await run(updated, 61 * MINUTE)).toEqual([])
    expect(providerReads).toBe(0)
    expect(status(who, PI_BOLT)).toMatchObject({ state: 'closed', reason: 'wait_expired' })
  })
})

const payload = z.object({
  payload: z.object({ expected: z.unknown(), result: z.unknown() })
})

describe.each([
  ['Pi-Bolt', PI_BOLT],
  ['Pi Durable', PI_DURABLE]
])('the %s fixture', (_name, engine) => {
  it('takes one completion, matched on host, provider, task, check and input', async () => {
    const { who, answer } = await follow(engine)
    job = { ...job, status: 'passed' }
    await checks.pass(followers)
    await checks.pass(followers)
    const wakes = await run(who, 10 * MINUTE)
    expect(wakes).toHaveLength(1)
    const { expected, result } = payload.parse(wakes[0]).payload
    expect(answer).toMatchObject({ expected })
    expect(expected).toMatchObject({
      checkId: 'verify',
      member: { key: WORKSPACE, host: 'local' },
      environment: 'github-actions',
      grant: { id: engine.task.id, revision: String(engine.task.generation) },
      input: { kind: 'git-worktree', head: HEAD, changes: 'clean' }
    })
    expect(assessCheckResult(result, expected)).toEqual({ applicability: 'applies', reasons: [] })
  })

  it('cancels the wake of a replaced controller, which can no longer act', async () => {
    const { who } = await follow(engine)
    const next = { ...engine.task, generation: engine.task.generation + 1 }
    job = { ...job, status: 'passed' }
    await checks.pass(followers)
    await checks.pass(followers)
    const taken = claim(who)
    expect(taken?.wake).toBeDefined()

    expect(control(who, engine, 'active', next.generation)).toMatchObject({ cancelled: 1 })
    expect(() =>
      store.run(who.identity, 'jobs.checkpoint', {
        lease: taken?.lease,
        checkpoint: null,
        status: 'done'
      })
    ).toThrow('stale_lease')
    expect(() => control(who, engine, 'active')).toThrow('controller_superseded')
    expect(await run(who)).toEqual([])

    await follow({ ...engine, task: next, wait: { ...engine.wait, attempt: 9 } })
    expect(await run(who)).toHaveLength(1)
  })
})
