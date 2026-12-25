import { expect, it } from 'vitest'
import { z } from 'zod'
import type { Loss } from './exit-boundaries'
import {
  FOLDER_PROJECT,
  GIT_PROJECT,
  GIT_WORKTREE,
  recoveryHosts,
  type PluginRecoveryHost
} from './plugin-recovery-host'
import { onlyWorkstream } from './plugin-work-routes'
import { recordObservation } from './recovery-observation'

const openHost = recoveryHosts()
const GUIDE = 'https://example.com/guide'
/** After this, an owner that has nothing of a start proves that it never began. */
const SETTLED_AFTER_MS = 60_000
const PLUGIN = 'quirky.project-resources'

type Start = {
  name: 'task in a folder' | 'investigation in a worktree' | 'loop in a folder' | 'Workstream'
  projectKey: string
  plan: { target: string; workspaceId?: string; agent?: string }
  /** What the resource's "Used in" entry names. */
  usedIn: 'session' | 'loop' | 'workstream'
}
const TASK: Start = {
  name: 'task in a folder',
  projectKey: FOLDER_PROJECT,
  plan: { target: 'task', workspaceId: FOLDER_PROJECT, agent: 'claude' },
  usedIn: 'session'
}
const INVESTIGATION: Start = {
  name: 'investigation in a worktree',
  projectKey: GIT_PROJECT,
  plan: { target: 'investigation', workspaceId: `worktree:${GIT_WORKTREE}` },
  usedIn: 'session'
}
const LOOP: Start = {
  name: 'loop in a folder',
  projectKey: FOLDER_PROJECT,
  plan: { target: 'loop', workspaceId: FOLDER_PROJECT },
  usedIn: 'loop'
}
const WORKSTREAM: Start = {
  name: 'Workstream',
  projectKey: FOLDER_PROJECT,
  plan: { target: 'workstream', agent: 'claude' },
  usedIn: 'workstream'
}

const entryReply = z.object({
  ok: z.literal(true),
  value: z.object({ entry: z.object({ id: z.string(), revision: z.number() }) })
})
const startReply = z.object({
  ok: z.literal(true),
  value: z.object({
    id: z.string(),
    digest: z.string(),
    state: z.string(),
    worker: z.string().nullable(),
    canSend: z.boolean(),
    preview: z.object({ prompt: z.string() }).nullish()
  })
})
const usesReply = z.object({
  ok: z.literal(true),
  value: z.object({ items: z.array(z.object({ kind: z.string() })), total: z.number() })
})

/** One reviewed draft, asked about the way the panel does. */
class ReviewedStart {
  private constructor(
    readonly host: PluginRecoveryHost,
    private readonly start: Start,
    private readonly resource: { id: string; revision: number },
    readonly plan: z.infer<typeof startReply>['value']
  ) {}

  static async plan(host: PluginRecoveryHost, start: Start): Promise<ReviewedStart> {
    const { projectKey } = start
    const call = (command: string, input: object) =>
      host.invoke('project-resources', command, { projectKey, ...input })
    const target = { kind: 'url', url: GUIDE }
    const saved = entryReply.parse(
      await call('resources.save', { operationId: 'save-guide', target, label: 'Guide' })
    )
    const { id, revision } = saved.value.entry
    const shared = entryReply.parse(
      await call('resources.share', {
        operationId: 'share-guide',
        id,
        expectedRevision: revision,
        visibility: 'agents'
      })
    )
    const planned = startReply.parse(
      await call('starts.plan', { ...start.plan, goal: 'Fix the login page', resources: [{ id }] })
    )
    const reviewed = new ReviewedStart(host, start, shared.value.entry, planned.value)
    // Saving what was reviewed starts nothing and never reads as started.
    expect(planned.value.state).toBe('draft')
    expect(await reviewed.uses()).toEqual([])
    expect(reviewed.launches()).toEqual({ asked: 0, started: 0 })
    return reviewed
  }

  private call(command: string, input: object): Promise<unknown> {
    const { projectKey } = this.start
    return this.host.invoke('project-resources', command, { projectKey, ...input })
  }

  press(): Promise<unknown> {
    const { id, digest } = this.plan
    return this.call('starts.confirm', { id, digest })
  }

  async confirm() {
    return startReply.parse(await this.press()).value
  }

  async check() {
    return startReply.parse(await this.call('starts.check', { id: this.plan.id })).value
  }

  /** Asks until the owner has settled it, because some answers arrive after the press returned. */
  async checkUntil(expected: { state: string; worker?: string }) {
    const deadline = performance.now() + 10_000
    for (;;) {
      const now = await this.check()
      const isThere =
        now.state === expected.state && (!expected.worker || now.worker === expected.worker)
      if (isThere) {
        return now
      }
      if (performance.now() > deadline) {
        throw new Error(`Still ${now.state}, with its worker ${now.worker}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  async uses(): Promise<string[]> {
    const reply = usesReply.parse(
      await this.call('resources.backlinks', { id: this.resource.id })
    ).value
    expect(reply.total).toBe(reply.items.length)
    return reply.items.map(({ kind }) => kind)
  }

  rename(): Promise<unknown> {
    const { id, revision: expectedRevision } = this.resource
    return this.call('resources.rename', {
      operationId: 'rename-guide',
      id,
      expectedRevision,
      label: 'Newer guide'
    })
  }

  /** Times a launch reached the agent boundary, and agents that really started. */
  launches(): { asked: number; started: number } {
    const { agents, loops } = this.host
    return {
      asked: agents.launchRequests + loops.launchRequests,
      started: agents.started.length + loops.launches
    }
  }

  /** The start is applied, and looking again or pressing again adds nothing. */
  async expectOneOfEach(worker = 'started'): Promise<void> {
    const once = this.launches()
    expect(once.started).toBe(1)
    expect(await this.checkUntil({ state: 'applied', worker })).toMatchObject({ canSend: false })
    await this.check()
    await this.press()
    expect(this.launches()).toEqual(once)
    expect(await this.uses()).toEqual([this.start.usedIn])
  }

  /** The owner has nothing of it, so what was reviewed can be sent again, once. */
  async expectSendableAgain(): Promise<void> {
    expect(this.launches().started).toBe(0)
    expect(await this.check()).toMatchObject({ state: 'unknown', canSend: false })
    await this.press()
    expect(this.launches().started).toBe(0)
    this.host.advance(SETTLED_AFTER_MS)
    expect(await this.check()).toMatchObject({ state: 'not_found', canSend: true })
    expect(await this.uses()).toEqual([])
  }

  /** Nobody can tell what became of it, so nothing offers to send it again. */
  async expectUnresolved(started: 0 | 1): Promise<void> {
    this.host.advance(SETTLED_AFTER_MS)
    expect(await this.check()).toMatchObject({ state: 'unknown', canSend: false })
    await this.press()
    expect(this.launches().started).toBe(started)
    expect(await this.uses()).toEqual([])
  }

  record(exit: string, lost: Loss | 'none', outcome: string): void {
    const { asked, started } = this.launches()
    recordObservation({
      request: 'resource start',
      owner: this.start.name,
      exit,
      lost,
      outcome,
      counters: { launchRequests: asked, sessionsStarted: started }
    })
  }
}

/** Presses the start button and loses one process, or one answer, at a boundary. */
async function pressAndLose(reviewed: ReviewedStart, boundary: string, loss: Loss): Promise<void> {
  const { host } = reviewed
  const lost = host.boundaries.arm(boundary, loss)
  if (loss === 'reply') {
    expect(await reviewed.confirm()).toMatchObject({ state: 'unknown', canSend: false })
    await lost
    return
  }
  const interrupted = expect(reviewed.press()).rejects.toThrow(`${PLUGIN}] worker`)
  await lost
  if (loss === 'host') {
    host.restart()
  }
  await interrupted
}

/** Ends whatever still waits for an answer, however far it got. */
async function pressAndLoseHost(reviewed: ReviewedStart, boundary: string): Promise<void> {
  const { host } = reviewed
  const lost = host.boundaries.arm(boundary, 'host')
  const pressing = reviewed.press().catch(() => null)
  await lost
  host.restart()
  await pressing
}

const AGENT_STARTS = [TASK, INVESTIGATION]
const LOSSES = ['host', 'worker', 'reply'] as const
const HOST_LOSSES = ['host', 'reply'] as const
const forEachAgent = <L extends Loss>(losses: readonly L[]) =>
  AGENT_STARTS.flatMap((start) => losses.map((loss) => ({ start, owner: start.name, loss })))

it.each([
  { start: TASK, surface: 'chat', permissionMode: 'ask', workspaceId: FOLDER_PROJECT },
  { start: INVESTIGATION, surface: 'terminal', permissionMode: 'plan', workspaceId: GIT_WORKTREE }
])(
  'starts one agent exactly as reviewed for a double press on a $start.name',
  async ({ start, ...reviewedAs }) => {
    const reviewed = await ReviewedStart.plan(await openHost(), start)
    const [first, second] = await Promise.all([reviewed.confirm(), reviewed.confirm()])

    expect([first.state, second.state].sort()).toEqual(['applied', 'sending'])
    expect(reviewed.host.agents.started).toEqual([
      { agent: 'claude', prompt: reviewed.plan.preview?.prompt, ...reviewedAs }
    ])
    await reviewed.expectOneOfEach()
    expect(reviewed.launches()).toEqual({ asked: 1, started: 1 })
    reviewed.record('none', 'none', 'one agent and one backlink for a double press')
  }
)

it.each(forEachAgent(LOSSES))(
  'lets a $owner be sent again once when the $loss was lost before the launch',
  async ({ start, loss }) => {
    const reviewed = await ReviewedStart.plan(await openHost(), start)
    await pressAndLose(reviewed, `${PLUGIN} sessions.launch requested`, loss)

    await reviewed.expectSendableAgain()
    expect(await reviewed.confirm()).toMatchObject({ state: 'applied' })
    await reviewed.expectOneOfEach()
    expect(reviewed.launches().asked).toBe(1)
    reviewed.record('before intent', loss, 'reported as not started, then sent again once')
  }
)

it.each(forEachAgent(HOST_LOSSES))(
  'says that a $owner is not known when the $loss was lost as its launch began',
  async ({ start, loss }) => {
    const reviewed = await ReviewedStart.plan(await openHost(), start)
    await pressAndLose(reviewed, 'agent.launchReplay requested', loss)

    await reviewed.expectUnresolved(0)
    reviewed.record('after intent', loss, 'nothing started, stays unknown, not offered again')
  }
)

it.each(forEachAgent(HOST_LOSSES))(
  'adds the backlink of a $owner when its evidence arrives after the $loss was lost',
  async ({ start, loss }) => {
    const reviewed = await ReviewedStart.plan(await openHost(), start)
    await pressAndLose(reviewed, 'agent.launchReplay performed', loss)

    await reviewed.expectUnresolved(1)
    reviewed.host.agents.deliverLaunchEvidence()
    await reviewed.expectOneOfEach()
    expect(reviewed.launches().asked).toBe(1)
    reviewed.record('after the side effect', loss, 'held as unknown, late evidence adds one link')
  }
)

it.each(forEachAgent(LOSSES))(
  'finds the one agent of a $owner when its answer is lost with the $loss',
  async ({ start, loss }) => {
    const reviewed = await ReviewedStart.plan(await openHost(), start)
    await pressAndLose(reviewed, `${PLUGIN} sessions.launch answered`, loss)

    await reviewed.expectOneOfEach()
    expect(reviewed.launches().asked).toBe(1)
    reviewed.record('before acknowledgement', loss, 'Check finds the agent and adds one backlink')
  }
)

it('settles a launch that outlasts the command that asked for it', async () => {
  const host = await openHost()
  host.commandLimitMs = 4_000
  const reviewed = await ReviewedStart.plan(host, TASK)
  const launch = host.boundaries.hold('agent.launchReplay requested')
  const outlasted = expect(reviewed.press()).rejects.toThrow('timed out after 4000ms')
  await launch.reached
  await outlasted

  expect(await reviewed.check()).toMatchObject({ state: 'sending', canSend: false })
  launch.release()
  await reviewed.checkUntil({ state: 'applied' })
  await reviewed.expectOneOfEach()
  expect(reviewed.launches().asked).toBe(1)
  reviewed.record('none', 'reply', 'a slow launch settles through Check')
})

it('says that the agent was stopped when its plugin exited while it started', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), TASK)
  const { host } = reviewed
  const launch = host.boundaries.hold('agent.launchReplay requested')
  const interrupted = expect(reviewed.press()).rejects.toThrow(`${PLUGIN}] worker`)
  await launch.reached
  host.killWorker(PLUGIN)
  await interrupted
  launch.release()

  expect(await reviewed.checkUntil({ state: 'applied' })).toMatchObject({
    worker: 'stopped',
    canSend: false
  })
  expect([...host.agents.sessions.values()].map(({ open }) => open)).toEqual([false])
  await reviewed.press()
  expect(reviewed.launches()).toEqual({ asked: 1, started: 1 })
  expect(await reviewed.uses()).toEqual([])
  reviewed.record('after intent', 'worker', 'the host stopped the agent, no backlink')
})

const shownLoop = ({ host }: ReviewedStart) => host.loops.shown.at(-1)
const pressStartLoop = (reviewed: ReviewedStart) =>
  reviewed.host.loops.startLoop(shownLoop(reviewed))

/** New loop is open with what was reviewed, and nothing runs. */
async function expectWaiting(reviewed: ReviewedStart): Promise<void> {
  expect(await reviewed.check()).toMatchObject({ state: 'opened' })
  expect(shownLoop(reviewed)?.prompt).toBe(reviewed.plan.preview?.prompt)
  expect(reviewed.launches()).toEqual({ asked: 0, started: 0 })
  expect(await reviewed.uses()).toEqual([])
}

it.each(['none', 'worker', 'reply'] as const)(
  'starts one loop for two presses after New loop opened, losing: %s',
  async (loss) => {
    const reviewed = await ReviewedStart.plan(await openHost(), LOOP)
    if (loss === 'none') {
      expect(await reviewed.confirm()).toMatchObject({ state: 'opened' })
    } else {
      await pressAndLose(reviewed, `${PLUGIN} sessions.draftLoop answered`, loss)
    }
    await expectWaiting(reviewed)

    const [first, second] = await Promise.all([pressStartLoop(reviewed), pressStartLoop(reviewed)])
    expect(second.id).toBe(first.id)
    await reviewed.expectOneOfEach()
    await expect(pressStartLoop(reviewed)).rejects.toThrow('already started')
    expect(reviewed.launches()).toEqual({ asked: 1, started: 1 })
    reviewed.record(
      loss === 'none' ? 'none' : 'before acknowledgement',
      loss,
      'one loop and one backlink for a double press'
    )
  }
)

it('opens New loop again after the host that held the draft exited', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), LOOP)
  await pressAndLose(reviewed, `${PLUGIN} sessions.draftLoop answered`, 'host')
  const { host } = reviewed
  const older = shownLoop(reviewed)

  await reviewed.expectSendableAgain()
  expect(await reviewed.confirm()).toMatchObject({ state: 'opened' })
  await expect(host.loops.startLoop(older)).rejects.toThrow('left too long')
  await expectWaiting(reviewed)
  await pressStartLoop(reviewed)
  await reviewed.expectOneOfEach()
  reviewed.record(
    'before acknowledgement',
    'host',
    'the old dialog starts nothing, the new one once'
  )
})

it.each(HOST_LOSSES)(
  'never starts a second loop when the %s was lost after its agent opened',
  async (loss) => {
    const reviewed = await ReviewedStart.plan(await openHost(), LOOP)
    const { host } = reviewed
    await reviewed.confirm()
    const lost = host.boundaries.arm('agent.launchTerminal performed', loss)
    // An exited host never answers, so only the lost reply can be waited for.
    const starting = pressStartLoop(reviewed).catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    } else {
      await starting
    }

    await reviewed.expectUnresolved(1)
    await expect(pressStartLoop(reviewed)).rejects.toThrow('already started')
    expect(reviewed.launches()).toEqual({ asked: 1, started: 1 })
    reviewed.record('after the side effect', loss, 'stays unknown, not offered again')
  }
)

it('finds a loop that started before its host exited', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), LOOP)
  await reviewed.confirm()
  await pressStartLoop(reviewed)
  reviewed.host.restart()

  await reviewed.expectOneOfEach()
  reviewed.record('none', 'host', 'one loop and one backlink after a restart')
})

it('starts no loop from a resource that was edited while New loop was open', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), LOOP)
  await reviewed.confirm()
  await reviewed.rename()

  await expect(pressStartLoop(reviewed)).rejects.toThrow('Preview it again')
  reviewed.host.advance(SETTLED_AFTER_MS)
  expect(await reviewed.press()).toMatchObject({ ok: false, code: 'start_changed' })
  expect(reviewed.launches()).toEqual({ asked: 0, started: 0 })
  expect(await reviewed.uses()).toEqual([])
  reviewed.record('none', 'none', 'an edit ends the draft, nothing starts')
})

it('starts nothing from a resource that was edited after the preview', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), TASK)
  await reviewed.rename()

  expect(await reviewed.press()).toMatchObject({ ok: false, code: 'start_changed' })
  expect(reviewed.launches()).toEqual({ asked: 0, started: 0 })
  expect(await reviewed.uses()).toEqual([])
})

it.each(['pressed', 'not pressed'])(
  'starts nothing once access was taken back and given again, %s meanwhile',
  async (meanwhile) => {
    const reviewed = await ReviewedStart.plan(await openHost(), TASK)
    const { host } = reviewed
    await host.grant('project-resources', [GIT_PROJECT])
    if (meanwhile === 'pressed') {
      await expect(reviewed.press()).rejects.toThrow('scope_denied')
    }
    await host.grant('project-resources', [FOLDER_PROJECT, GIT_PROJECT])

    expect(await reviewed.press()).toMatchObject({ ok: false, code: 'start_changed' })
    expect(await reviewed.confirm()).toMatchObject({ state: 'canceled', canSend: false })
    expect(reviewed.launches()).toEqual({ asked: 0, started: 0 })
    expect(await reviewed.uses()).toEqual([])
    reviewed.record('none', 'none', 'a new approval needs a new preview, nothing starts')
  }
)

it('starts no loop once access was taken back and given again while New loop was open', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), LOOP)
  const { host } = reviewed
  await reviewed.confirm()
  await host.grant('project-resources', [GIT_PROJECT])
  await host.grant('project-resources', [FOLDER_PROJECT, GIT_PROJECT])

  await expect(pressStartLoop(reviewed)).rejects.toThrow('Preview it again')
  expect(reviewed.launches()).toEqual({ asked: 0, started: 0 })
  expect(await reviewed.uses()).toEqual([])
})

const CREATE = `${PLUGIN} requests.send work.createFromResources`

it.each(['none', 'worker', 'reply'] as const)(
  'creates one Workstream with one coordinator for a double press, losing: %s',
  async (loss) => {
    const reviewed = await ReviewedStart.plan(await openHost(), WORKSTREAM)
    if (loss === 'none') {
      const both = await Promise.all([reviewed.confirm(), reviewed.confirm()])
      expect(both.map(({ state }) => state).sort()).toEqual(['applied', 'sending'])
    } else {
      await pressAndLose(reviewed, `${CREATE} answered`, loss)
    }

    await reviewed.checkUntil({ state: 'applied', worker: 'started' })
    await reviewed.expectOneOfEach()
    expect(reviewed.launches()).toEqual({ asked: 1, started: 1 })
    expect(onlyWorkstream(reviewed.host, FOLDER_PROJECT)).toMatchObject({
      tracker: null,
      goal: reviewed.plan.preview?.prompt
    })
    reviewed.record(
      loss === 'none' ? 'none' : 'before acknowledgement',
      loss,
      'one Workstream, one coordinator and one backlink'
    )
  }
)

it.each(LOSSES)(
  'lets a Workstream be sent again once when the %s was lost before it was asked for',
  async (loss) => {
    const reviewed = await ReviewedStart.plan(await openHost(), WORKSTREAM)
    await pressAndLose(reviewed, `${CREATE} requested`, loss)

    await reviewed.expectSendableAgain()
    expect(await reviewed.confirm()).toMatchObject({ state: 'applied' })
    await reviewed.checkUntil({ state: 'applied', worker: 'started' })
    await reviewed.expectOneOfEach()
    expect(reviewed.launches().asked).toBe(1)
    reviewed.record('before intent', loss, 'reported as not started, then sent again once')
  }
)

it('says that a Workstream is not known when its host exited while it was created', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), WORKSTREAM)
  await pressAndLoseHost(reviewed, 'quirky.workstreams workspaces.createFolder requested')

  await reviewed.expectUnresolved(0)
  reviewed.record('after intent', 'host', 'nothing started, stays unknown, not offered again')
})

it('names the Workstream whose coordinator started just before its host exited', async () => {
  const reviewed = await ReviewedStart.plan(await openHost(), WORKSTREAM)
  await pressAndLoseHost(reviewed, 'agent.launchReplay performed')

  await reviewed.expectOneOfEach('unknown')
  expect(reviewed.launches().asked).toBe(1)
  expect(onlyWorkstream(reviewed.host, FOLDER_PROJECT).orchestratorSessionId).toBeNull()
  reviewed.record(
    'after the side effect',
    'host',
    'one Workstream and one backlink, its coordinator is not confirmed'
  )
})
