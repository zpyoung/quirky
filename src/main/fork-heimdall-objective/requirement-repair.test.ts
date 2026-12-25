import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { RequirementResult } from '../../shared/fork-heimdall-objective/requirement-verification'
import type { RequirementRequest } from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
  LAUNCH_CLIENT_ONE_ID,
  launchContract,
  launchWorkers,
  probeLaunches,
  writeWorkspaceFile,
  type LaunchCorrection,
  type LaunchReview
} from './launch-scenario-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import {
  askedRequirements,
  createRequirementTrackingHost,
  requirementResults,
  type RequirementTrackingHostOptions
} from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

type RequirementEdit = Extract<RequirementRequest, { kind: 'edit' }>['edits'][number]

const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  hosts.splice(0).forEach((host) => host.close())
  await cleanupTemporaryDirectories(temporaryDirectories)
})

const ONE_ID: LaunchCorrection = {
  taskKey: 'one-request-id',
  client: LAUNCH_CLIENT_ONE_ID,
  requirementIds: ['R2', 'R3']
}
/** Still starts a second run after a lost answer. */
const NO_FIX: LaunchCorrection = {
  taskKey: 'rename-variable',
  client: `${LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT}// renamed\n`,
  requirementIds: ['R2']
}

/** Runs the launch probe; a duplicate run also breaks the kept output, from the same cause. */
const reviewWithSharedCause: LaunchReview = async (workspacePath, prompt) => {
  const judge = await probeLaunches(workspacePath)
  const duplicate = judge('R2').verdict === 'missing'
  const cause = 'new-id-per-attempt'
  return requirementResults(prompt, (id): Partial<RequirementResult> => {
    if (!duplicate || id === 'R1') {
      return judge(id)
    }
    return id === 'R2'
      ? { ...judge(id), cause }
      : { verdict: 'partial', reason: 'Prints two runs.', cause, inputs: ['src/client.mjs'] }
  })
}

type RepairHostOptions = Partial<Pick<RequirementTrackingHostOptions, 'workspace' | 'owner'>> & {
  corrections?: LaunchCorrection[]
  review?: LaunchReview
  tier?: 'express' | 'standard'
}

async function repairHost({ corrections, review, tier, ...options }: RepairHostOptions = {}) {
  const host = await createRequirementTrackingHost({
    workspace: 'folder',
    ...options,
    contract: { ...launchContract('enforced'), lanesEnabled: false, ...(tier ? { tier } : {}) },
    temporaryDirectories,
    answer: launchWorkers({
      workspacePath: () => host.target.workspacePath,
      client: LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
      review,
      corrections
    })
  })
  hosts.push(host)
  host.approve((await host.run()).action)
  return host
}

type RepairHost = Awaited<ReturnType<typeof repairHost>>

async function tickUntil(
  host: RepairHost,
  reached: (action: ObjectiveAction) => boolean
): Promise<void> {
  for (let step = 0; step < 60; step += 1) {
    const { action, held } = await host.tick()
    if (action && reached(action)) {
      return
    }
    expect(held).toBeUndefined()
  }
  throw new Error('The run never got there')
}

const verified = (action: ObjectiveAction): boolean =>
  action.kind === 'ingest-verdict' && action.role === 'reviewer'

function repairs(host: RepairHost): string[] {
  return host.dispatched
    .filter(({ action }) => action.kind === 'dispatch-planner' && action.plannerMode === 'repair')
    .map(({ prompt }) => prompt)
}

/** The gaps one repair planner was shown, by shared cause. */
function shownGaps(prompt: string): string[][] {
  const shown = /CONFIRMED REQUIREMENT GAPS JSON \(revision \d+\):\\n(\[.*?\])\\n/u.exec(prompt)
  const groups: { requirements: { id: string }[] }[] = shown
    ? JSON.parse(JSON.parse(`"${shown[1]}"`))
    : []
  return groups.map(({ requirements }) => requirements.map(({ id }) => id))
}

function entry(host: RepairHost, id: string) {
  return host.detail().requirements?.verification?.requirements.find((item) => item.id === id)
}

async function rescope(host: RepairHost, edit: RequirementEdit): Promise<void> {
  const { requirements } = host.objectiveStore
  requirements.request(host.watcherId, host.contract, {
    kind: 'edit',
    version: 1,
    baseRevision: requirements.approved(host.watcherId)?.revision ?? 0,
    reason: 'The scope changed.',
    edits: [edit]
  })
  const { action } = await host.run()
  expect(action?.kind).toBe('approve-requirements')
  host.approve(action)
}

describe('bounded repair of confirmed requirement gaps', () => {
  it.each(['folder', 'git'] as const)(
    'corrects two gaps that share a cause with one repair, across restarts and replays (%s)',
    async (workspace) => {
      const host = await repairHost({
        workspace,
        corrections: [ONE_ID],
        review: reviewWithSharedCause
      })
      await tickUntil(host, (action) => action.kind === 'apply-plan-patch')
      const applied = host.entries.pop()
      expect(applied).toMatchObject({ action: { kind: 'apply-plan-patch' }, effect: 'landed' })
      host.restart()
      const [patch] = host.objectiveStore.listPlanPatches(host.watcherId)
      const history = () => host.objectiveStore.requirementRepairs.histories(host.watcherId)
      const spent = history()
      expect(
        host.objectiveStore.applyPlanPatch({
          watcherId: host.watcherId,
          patchId: patch.id,
          amendedAtMs: 9_999_999,
          frozenTaskKeys: ['server', 'client']
        })
      ).toMatchObject({ ok: true, replayed: true })
      expect(history()).toEqual(spent)

      await host.run()
      expect(repairs(host).map(shownGaps)).toEqual([[['R2', 'R3']]])
      expect(
        host.dispatched
          .filter(({ action }) => action.kind === 'dispatch-node')
          .map(({ action }) => 'taskKey' in action && action.taskKey)
      ).toEqual(['server', 'client', 'one-request-id'])
      for (const id of ['R2', 'R3']) {
        expect(entry(host, id)).toMatchObject({
          verdict: 'met',
          repairs: {
            appliedCount: 1,
            openCount: 0,
            applied: [{ patchId: patch.id, taskKeys: ['one-request-id'], authority: 'allowance' }]
          }
        })
      }
      expect(host.detail().landing).toHaveLength(1)
    }
  )

  it('verifies a repair again when only extra passes review the run', async () => {
    const host = await repairHost({ tier: 'express', corrections: [ONE_ID] })
    expect((await host.run()).held).toBe('landed-at-bar')
    expect(repairs(host)).toHaveLength(1)
    expect(entry(host, 'R2')?.verdict).toBe('met')
  })

  it('closes only what was verified again, then asks once instead of repairing twice', async () => {
    const host = await repairHost({
      corrections: [
        { ...NO_FIX, requirementIds: ['R2', 'R3'] },
        { ...ONE_ID, requirementIds: ['R2'] }
      ],
      review: async (workspacePath, prompt) => {
        const judge = await probeLaunches(workspacePath)
        const first = askedRequirements(prompt)?.ids.includes('R1')
        return requirementResults(prompt, (id) =>
          id === 'R3' && first ? { verdict: 'partial', reason: 'Not yet kept.' } : judge(id)
        )
      }
    })
    const waiting = await host.run()

    expect(waiting).toMatchObject({
      held: 'awaiting-approval',
      action: {
        kind: 'dispatch-planner',
        plannerMode: 'repair',
        approvalRequired: true,
        unmetRequirementIds: ['R2'],
        attemptedTaskKeys: ['rename-variable'],
        summary: expect.stringMatching(
          /Already applied: rename-variable\..*R2 is missing: A lost answer/su
        )
      }
    })
    expect(entry(host, 'R3')?.verdict).toBe('met')
    host.restart()
    expect((await host.run()).action).toEqual(waiting.action)
    expect(repairs(host)).toHaveLength(1)
    expect(host.detail().landing).toEqual([])

    host.approve(waiting.action)
    await host.run()
    expect(repairs(host).map(shownGaps)).toEqual([[['R2'], ['R3']], [['R2']]])
    expect(entry(host, 'R2')).toMatchObject({
      verdict: 'met',
      repairs: { applied: [{ authority: 'allowance' }, { authority: 'approval' }] }
    })
    expect(host.detail().landing).toHaveLength(1)
  })

  it('hands a second miss to the configured owner as one blocked decision', async () => {
    const host = await repairHost({ corrections: [NO_FIX, ONE_ID], owner: { agent: 'claude' } })
    const waiting = await host.run()

    expect(waiting).toMatchObject({
      held: 'deviation',
      deviation: {
        kind: 'review-blocked',
        summary: 'Still not met: R2',
        detail: expect.stringMatching(/Options: .*Already applied: rename-variable\./su)
      }
    })
    host.restart()
    expect((await host.run()).deviation).toEqual(waiting.deviation)
    expect(repairs(host)).toHaveLength(1)
    expect(host.detail().landing).toEqual([])

    await host.tick({ kind: 'dispatch-planner', guidance: 'Reuse the first request ID.' })
    await host.run()
    expect(entry(host, 'R2')).toMatchObject({
      verdict: 'met',
      repairs: { applied: [{ authority: 'allowance' }, { authority: 'owner' }] }
    })
    expect(host.detail().landing).toHaveLength(1)
  })

  it('spends the same allowance when the ordinary review blocks as well', async () => {
    const host = await repairHost({
      corrections: [NO_FIX, ONE_ID],
      review: async (workspacePath, prompt) => ({
        ...requirementResults(prompt, await probeLaunches(workspacePath)),
        verdict: 'block'
      })
    })
    expect(await host.run()).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'dispatch-planner', unmetRequirementIds: ['R2'] }
    })
    expect(repairs(host)).toHaveLength(1)
  })

  it('asks after two repairs that address nothing, and a refusal delivers nothing', async () => {
    const host = await repairHost({
      corrections: [
        { ...NO_FIX, requirementIds: ['R1'] },
        { ...NO_FIX, requirementIds: ['R1'] }
      ]
    })
    const waiting = await host.run()

    expect(waiting).toMatchObject({
      held: 'awaiting-approval',
      action: {
        kind: 'dispatch-planner',
        summary: expect.stringContaining('R2 was found unmet, so map it to a corrective task')
      }
    })
    expect(entry(host, 'R2')?.repairs).toMatchObject({ appliedCount: 0, openCount: 2 })
    host.approve(waiting.action, 'rejected')
    expect((await host.run()).held).toBe('awaiting-approval')
    expect(repairs(host)).toHaveLength(2)
    expect(host.detail().landing).toEqual([])
  })

  it('stops asking about refused repairs once the workspace was corrected by hand', async () => {
    const host = await repairHost({
      corrections: [
        { ...NO_FIX, requirementIds: ['R1'] },
        { ...NO_FIX, requirementIds: ['R1'] }
      ]
    })
    expect((await host.run()).held).toBe('awaiting-approval')

    await writeWorkspaceFile(host.target.workspacePath, 'src/client.mjs', LAUNCH_CLIENT_ONE_ID)
    await host.run()
    expect(repairs(host)).toHaveLength(2)
    expect(entry(host, 'R2')?.verdict).toBe('met')
    expect(host.detail().landing).toHaveLength(1)
  })

  it('takes two refused repairs to the configured owner as well', async () => {
    const host = await repairHost({
      owner: { agent: 'claude' },
      corrections: [
        { ...NO_FIX, requirementIds: ['R1'] },
        { ...NO_FIX, requirementIds: ['R1'] }
      ]
    })
    expect(await host.run()).toMatchObject({
      held: 'deviation',
      deviation: { kind: 'review-blocked', summary: 'Still not met: R2' }
    })
    expect(repairs(host)).toHaveLength(2)
    expect(repairs(host)[1]).toContain('R2 was found unmet, so map it to a corrective task')
  })

  it('checks an outdated finding again instead of repairing it', async () => {
    const host = await repairHost({ corrections: [ONE_ID] })
    await tickUntil(host, verified)
    await writeWorkspaceFile(host.target.workspacePath, 'src/client.mjs', LAUNCH_CLIENT_ONE_ID)

    await host.run()
    expect(repairs(host)).toEqual([])
    expect(entry(host, 'R2')).toMatchObject({ verdict: 'met' })
    expect(entry(host, 'R2')?.repairs).toBeUndefined()
    expect(host.detail().landing).toHaveLength(1)
  })

  it('never repairs what nobody could check', async () => {
    const host = await repairHost({
      corrections: [ONE_ID],
      review: async (_path, prompt) =>
        requirementResults(prompt, () => ({ verdict: 'unverified', reason: 'No server to run.' }))
    })
    expect(await host.run()).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'dispatch-reviewer' }
    })
    expect(repairs(host)).toEqual([])
    expect(host.detail().landing).toEqual([])
  })

  it('starts no repair without budget, while stopped or after planning was switched off', async () => {
    const host = await repairHost({ corrections: [ONE_ID] })
    await tickUntil(host, verified)

    host.setTurnBudget(0)
    expect((await host.run()).held).toBe('budget-turns')
    host.setTurnBudget(100)
    host.setEnabled(false)
    expect((await host.run()).held).toBe('disabled')
    host.setEnabled(true)
    host.setCapabilities({ plan: 'off' })
    expect((await host.run()).held).toBe('requirements-unmet')
    expect(repairs(host)).toEqual([])
    expect(entry(host, 'R2')?.repairs).toBeUndefined()
    expect(host.detail().landing).toEqual([])
  })

  it('does not earn another correction from an unrelated scope change', async () => {
    const host = await repairHost({
      corrections: [
        NO_FIX,
        {
          taskKey: 'log-launches',
          client: `${NO_FIX.client}// log\n`,
          requirementIds: ['R4'],
          approvedRevision: 2
        }
      ]
    })
    await host.run()
    await rescope(host, {
      op: 'add',
      text: 'Launches are logged.',
      kind: 'deliver',
      required: true,
      verification: null
    })
    const waiting = await host.run()
    expect(shownGaps(repairs(host)[1])).toEqual([])
    expect(waiting).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'dispatch-planner', unmetRequirementIds: ['R2'] }
    })
    expect(entry(host, 'R2')?.repairs?.appliedCount).toBe(1)
    expect(host.detail().landing).toEqual([])

    await rescope(host, { op: 'correct', id: 'R2', required: false })
    await host.run()
    expect(host.detail().landing).toHaveLength(1)
  })
})
