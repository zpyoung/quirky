import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
import { recordObservation } from './recovery-observation'

const openHost = recoveryHosts()
const PLUGIN = 'quirky.project-resources'
const GUIDE = 'https://example.com/guide'

type Place = {
  owner: 'folder' | 'worktree'
  projectKey: string
  place: string
  layoutKey: string
  files: string[]
}
const FOLDER: Place = {
  owner: 'folder',
  projectKey: FOLDER_PROJECT,
  place: FOLDER_PROJECT,
  layoutKey: FOLDER_PROJECT,
  files: ['folders', 'notes']
}
const WORKTREE: Place = {
  owner: 'worktree',
  projectKey: GIT_PROJECT,
  place: `worktree:${GIT_WORKTREE}`,
  layoutKey: GIT_WORKTREE,
  files: ['worktrees', 'service']
}

const stepId = (n: number) => `step_00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TERMINAL = {
  kind: 'terminal',
  id: stepId(3),
  required: false,
  profile: 'default',
  title: 'Server'
}
const AGENT = { kind: 'agent', id: stepId(4), required: false, agent: 'claude', target: 'task' }

const entryReply = z.object({
  ok: z.literal(true),
  value: z.object({
    entry: z.object({
      id: z.string(),
      revision: z.number(),
      binding: z.object({ revision: z.number() })
    })
  })
})
const presetReply = z.object({
  ok: z.literal(true),
  value: z.object({ preset: z.object({ id: z.string() }) })
})
const previewReply = z.object({
  ok: z.literal(true),
  value: z.object({ runId: z.string(), revision: z.number(), digest: z.string() })
})
const runReply = z.object({
  ok: z.literal(true),
  value: z.object({
    runId: z.string(),
    steps: z.array(
      z.object({
        step: z.object({ id: z.string() }),
        status: z.string(),
        reason: z.string().nullable(),
        canTryAgain: z.boolean()
      })
    )
  })
})
const startReply = z.object({
  ok: z.literal(true),
  value: z.object({ id: z.string(), digest: z.string(), state: z.string() })
})
type Run = z.infer<typeof runReply>['value']
const statusesOf = ({ steps }: Run) => steps.map(({ status }) => status)

/** A saved preset of a file, a page and what else a test names, used the way the panel does. */
class SavedPreset {
  private constructor(
    readonly host: PluginRecoveryHost,
    private readonly at: Place,
    readonly presetId: string,
    readonly guideId: string
  ) {}

  static async save(host: PluginRecoveryHost, at: Place, more: object[]): Promise<SavedPreset> {
    const { projectKey } = at
    const call = (command: string, input: object) =>
      host.invoke('project-resources', command, { projectKey, ...input })
    await writeFile(join(host.profile, ...at.files, 'plan.md'), 'The plan\n')
    const saveAs = async (operationId: string, target: object) =>
      entryReply.parse(await call('resources.save', { operationId, target })).value.entry
    const plan = await saveAs('save-plan', { kind: 'project-path', path: 'plan.md', item: 'file' })
    const guide = await saveAs('save-guide', { kind: 'url', url: GUIDE })
    entryReply.parse(
      await call('resources.share', {
        operationId: 'share-guide',
        id: guide.id,
        expectedRevision: guide.revision,
        visibility: 'agents'
      })
    )
    const steps = [plan, guide].map(({ id, binding }, index) => ({
      kind: 'resource',
      id: stepId(index + 1),
      required: false,
      resourceId: id,
      bindingRevision: binding.revision
    }))
    const { preset } = presetReply.parse(
      await call('presets.save', {
        operationId: 'save-preset',
        name: 'Release review',
        definition: { version: 1, steps: [...steps, ...more] }
      })
    ).value
    return new SavedPreset(host, at, preset.id, guide.id)
  }

  call(command: string, input: object): Promise<unknown> {
    const { projectKey } = this.at
    return this.host.invoke('project-resources', command, { projectKey, ...input })
  }

  async preview() {
    const { presetId } = this
    const { place } = this.at
    const { value } = previewReply.parse(await this.call('presets.preview', { presetId, place }))
    return {
      runId: value.runId,
      press: () => this.call('presets.open', { presetId, place, ...value })
    }
  }

  async open(): Promise<Run> {
    const { press } = await this.preview()
    return runReply.parse(await press()).value
  }

  async run(runId: string): Promise<Run> {
    return runReply.parse(await this.call('presets.run', { runId })).value
  }

  async resume(runId: string, retried?: string): Promise<Run> {
    return runReply.parse(await this.call('presets.resume', { runId, stepId: retried })).value
  }

  startTerminal({ runId }: Run): Promise<unknown> {
    const reviewed = { workspaceId: this.at.place, title: TERMINAL.title }
    return this.call('presets.startTerminal', { runId, stepId: TERMINAL.id, reviewed })
  }

  planAgent({ runId }: Run): Promise<unknown> {
    return this.call('starts.plan', {
      target: 'task',
      goal: 'Review the release',
      workspaceId: this.at.place,
      agent: 'claude',
      resources: [{ id: this.guideId }],
      preset: { runId, stepId: AGENT.id }
    })
  }

  opened(): { files: number; pages: number } {
    return this.host.tabs.opened(this.at.layoutKey)
  }

  record(exit: string, lost: Loss, outcome: string): void {
    const { files, pages } = this.opened()
    recordObservation({
      request: 'workspace preset',
      owner: this.at.owner,
      exit,
      lost,
      outcome,
      counters: {
        tabsOpened: files + pages,
        shellsStarted: this.host.tabs.shells,
        launchRequests: this.host.agents.launchRequests,
        sessionsStarted: this.host.agents.started.length
      }
    })
  }
}

type Exit = {
  exit: string
  boundary: string
  /** Waits until this was crossed so many times first. */
  after?: { boundary: string; times: number }
}

/** Presses a button and loses one process, or one answer, on the way. */
async function loseAt(
  { host }: SavedPreset,
  press: () => Promise<unknown>,
  { boundary, after }: Exit,
  loss: Loss
): Promise<void> {
  const { boundaries } = host
  const held = Array.from({ length: after?.times ?? 0 }, () =>
    boundaries.hold(after?.boundary ?? '')
  )
  const last = held.pop()
  for (const { release } of held) {
    release()
  }
  let lost = last ? null : boundaries.arm(boundary, loss)
  const pressed = press().then(
    () => 'answered',
    () => 'interrupted'
  )
  if (last) {
    await last.reached
    lost = boundaries.arm(boundary, loss)
    last.release()
  }
  await lost
  if (loss === 'host') {
    host.restart()
  }
  const ended = await pressed
  if (loss !== 'reply') {
    expect(ended).toBe('interrupted')
  }
}

const LOSSES: Loss[] = ['host', 'worker', 'reply']
/** At the layout and the shell only the host is there, so no worker can exit. */
const HOST_LOSSES: Loss[] = ['host', 'reply']

type OpenExit = Exit & {
  losses: Loss[]
  /** What the run says right afterwards, and what is really open, when a process was lost. */
  left: [string[], { files: number; pages: number }]
  /** The same when only an answer was lost, because the command then goes on. */
  leftByReply: OpenExit['left']
}
const OPEN_EXITS: OpenExit[] = [
  {
    exit: 'after the run was saved',
    // Each time the store opens, the catalog is read first: once to look and once to save the run.
    boundary: `${PLUGIN} projects.catalog requested`,
    after: { boundary: `${PLUGIN} projects.catalog answered`, times: 2 },
    losses: LOSSES,
    left: [['pending', 'pending'], { files: 0, pages: 0 }],
    leftByReply: [['pending', 'pending'], { files: 0, pages: 0 }]
  },
  {
    exit: 'after the first tab was claimed',
    boundary: `${PLUGIN} workspaceTabs.open requested`,
    losses: LOSSES,
    left: [['unknown', 'pending'], { files: 0, pages: 0 }],
    leftByReply: [['unknown', 'opened'], { files: 0, pages: 1 }]
  },
  {
    exit: 'after the first tab opened',
    boundary: 'workspace.openTab performed',
    losses: HOST_LOSSES,
    left: [['unknown', 'pending'], { files: 1, pages: 0 }],
    leftByReply: [['unknown', 'opened'], { files: 1, pages: 1 }]
  },
  {
    exit: 'before the first answer was saved',
    boundary: `${PLUGIN} workspaceTabs.open answered`,
    losses: LOSSES,
    left: [['unknown', 'pending'], { files: 1, pages: 0 }],
    leftByReply: [['unknown', 'opened'], { files: 1, pages: 1 }]
  },
  {
    exit: 'after the first answer was saved',
    boundary: `${PLUGIN} workspaceTabs.open requested`,
    after: { boundary: `${PLUGIN} workspaceTabs.open answered`, times: 1 },
    losses: LOSSES,
    left: [['opened', 'unknown'], { files: 1, pages: 0 }],
    leftByReply: [['opened', 'unknown'], { files: 1, pages: 0 }]
  }
]

it.each(
  OPEN_EXITS.flatMap((lostAt) =>
    lostAt.losses.flatMap((loss) =>
      [FOLDER, WORKTREE].map((at) => ({ lostAt, at, loss, exit: lostAt.exit, owner: at.owner }))
    )
  )
)(
  'opens each tab of a preset once in a $owner when the $loss was lost $exit',
  async ({ lostAt, at, loss, exit }) => {
    const saved = await SavedPreset.save(await openHost(), at, [])
    const { runId, press } = await saved.preview()
    await loseAt(saved, press, lostAt, loss)

    // Reading it again opens nothing.
    const [statuses, tabs] = loss === 'reply' ? lostAt.leftByReply : lostAt.left
    expect(statusesOf(await saved.run(runId))).toEqual(statuses)
    expect(saved.opened()).toEqual(tabs)

    let run = await saved.resume(runId)
    for (const { step, canTryAgain } of run.steps) {
      if (canTryAgain) {
        run = await saved.resume(runId, step.id)
      }
    }
    expect(run.steps.filter(({ status }) => !['opened', 'reused'].includes(status))).toEqual([])
    expect(saved.opened()).toEqual({ files: 1, pages: 1 })
    expect(statusesOf(await saved.open())).toEqual(['reused', 'reused'])
    expect(saved.opened()).toEqual({ files: 1, pages: 1 })
    saved.record(exit, loss, 'one tab for each entry after Continue, Try again and a second run')
  }
)

const TERMINAL_EXITS: (Exit & { losses: Loss[]; shells: number })[] = [
  {
    exit: 'before its shell started',
    boundary: `${PLUGIN} workspaceTabs.startTerminal requested`,
    losses: LOSSES,
    shells: 0
  },
  {
    exit: 'once its shell ran',
    boundary: 'workspace.createTerminal performed',
    losses: HOST_LOSSES,
    shells: 1
  },
  {
    exit: 'before its answer was saved',
    boundary: `${PLUGIN} workspaceTabs.startTerminal answered`,
    losses: LOSSES,
    shells: 1
  }
]

it.each(
  TERMINAL_EXITS.flatMap((lostAt) =>
    lostAt.losses.flatMap((loss) =>
      [FOLDER, WORKTREE].map((at) => ({ lostAt, at, loss, exit: lostAt.exit, owner: at.owner }))
    )
  )
)(
  'starts one shell over three runs in a $owner when the $loss was lost $exit',
  async ({ lostAt, at, loss, exit }) => {
    const saved = await SavedPreset.save(await openHost(), at, [TERMINAL])
    const { tabs } = saved.host
    const first = await saved.open()
    expect(statusesOf(first)).toEqual(['opened', 'opened', 'review'])
    expect(tabs.shells).toBe(0)
    await loseAt(saved, () => saved.startTerminal(first), lostAt, loss)
    expect(statusesOf(await saved.run(first.runId))[2]).toBe('unknown')
    expect(tabs.shells).toBe(lostAt.shells)

    const second = await saved.open()
    expect(statusesOf(second)[2]).toBe(lostAt.shells === 1 ? 'reused' : 'review')
    await saved.startTerminal(second)
    expect(tabs.shells).toBe(1)
    const third = await saved.open()
    expect(statusesOf(third)).toEqual(['reused', 'reused', 'reused'])
    await saved.startTerminal(third)
    // The first run finds the shell as well.
    expect(statusesOf(await saved.resume(first.runId))[2]).toBe('started')
    expect(tabs.shells).toBe(1)
    saved.record(exit, loss, 'one shell over three runs')
  }
)

/** Asks its owner until it says that the agent was started. */
async function untilApplied(saved: SavedPreset, id: string): Promise<void> {
  const deadline = performance.now() + 10_000
  for (;;) {
    const { state } = startReply.parse(await saved.call('starts.check', { id })).value
    if (state === 'applied') {
      return
    }
    if (performance.now() > deadline) {
      throw new Error(`Still ${state}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

it.each(HOST_LOSSES)(
  'starts one agent over three runs when the %s was lost once it ran',
  async (loss) => {
    const saved = await SavedPreset.save(await openHost(), FOLDER, [AGENT])
    const { agents } = saved.host
    const first = await saved.open()
    expect(statusesOf(first)[2]).toBe('review')
    const { id, digest } = startReply.parse(await saved.planAgent(first)).value
    expect(agents.started).toHaveLength(0)
    const exit = 'once its agent ran'
    const lostAt = { exit, boundary: 'agent.launchReplay performed' }
    await loseAt(saved, () => saved.call('starts.confirm', { id, digest }), lostAt, loss)
    expect(statusesOf(await saved.run(first.runId))[2]).toBe('unknown')

    // Nobody can tell yet, so a second run doesn't offer another one.
    const second = await saved.open()
    expect(second.steps[2]).toMatchObject({ status: 'skipped', reason: 'start_unresolved' })
    expect(await saved.planAgent(second)).toMatchObject({ ok: false, code: 'start_unresolved' })

    agents.deliverLaunchEvidence()
    await untilApplied(saved, id)
    const third = await saved.open()
    expect(statusesOf(third)[2]).toBe('reused')
    expect(await saved.planAgent(third)).toMatchObject({ ok: false, code: 'preset_changed' })
    expect(statusesOf(await saved.run(first.runId))[2]).toBe('started')
    expect(agents.started).toHaveLength(1)
    saved.record(exit, loss, 'one agent over three runs')
  }
)
