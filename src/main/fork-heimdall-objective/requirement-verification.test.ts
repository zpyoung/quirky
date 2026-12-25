import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { RequirementVerificationEntry } from '../../shared/fork-heimdall-objective/requirement-verification'
import {
  LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
  LAUNCH_CLIENT_ONE_ID,
  LAUNCH_SERVER,
  LAUNCH_SERVER_ONE_RUN,
  launchContract,
  launchWorkers,
  reviewLaunches,
  writeWorkspaceFile,
  type LaunchReview
} from './launch-scenario-test-fixtures'
import { git } from './objective-git-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import {
  askedRequirements,
  createRequirementTrackingHost,
  requirementResults,
  type RequirementTrackingHostOptions
} from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  hosts.splice(0).forEach((host) => host.close())
  await cleanupTemporaryDirectories(temporaryDirectories)
})

type LaunchHostOptions = Partial<
  Pick<RequirementTrackingHostOptions, 'workspace' | 'contract' | 'capabilities' | 'beforeExecute'>
> & { mode?: 'advisory' | 'enforced'; client?: string; review?: LaunchReview }

/** Planning stops once a plan runs, so these runs hold on what verification found, not on a repair. */
async function launchHost({
  mode = 'enforced',
  client,
  review,
  beforeExecute,
  ...options
}: LaunchHostOptions) {
  const host = await createRequirementTrackingHost({
    workspace: 'folder',
    ...options,
    contract: { ...launchContract(mode), ...options.contract },
    temporaryDirectories,
    beforeExecute: async (action) => {
      if (action.kind === 'dispatch-node') {
        host.setCapabilities({ plan: 'off' })
      }
      await beforeExecute?.(action)
    },
    answer: launchWorkers({ workspacePath: () => host.target.workspacePath, client, review })
  })
  hosts.push(host)
  host.approve((await host.run()).action)
  return host
}

type LaunchHost = Awaited<ReturnType<typeof launchHost>>

function edit(host: LaunchHost, path: string, text: string): Promise<void> {
  return writeWorkspaceFile(host.target.workspacePath, path, text)
}

function entry(host: LaunchHost, id: string): RequirementVerificationEntry | undefined {
  return host.detail().requirements?.verification?.requirements.find((item) => item.id === id)
}

function reviews(host: LaunchHost): (string[] | null)[] {
  return host.dispatched
    .filter(({ action }) => action.kind === 'dispatch-reviewer')
    .map(({ prompt }) => askedRequirements(prompt)?.ids ?? null)
}

async function tickUntil(
  host: LaunchHost,
  reached: (action: ObjectiveAction | null) => boolean
): Promise<void> {
  for (let step = 0; step < 40; step += 1) {
    const { action, held } = await host.tick()
    if (reached(action)) {
      return
    }
    expect(held).toBeUndefined()
  }
  throw new Error('The run never got there')
}

const ingested = (action: ObjectiveAction | null): boolean =>
  action?.kind === 'ingest-verdict' && action.role === 'reviewer'

describe('independent verification of approved requirements', () => {
  it.each(['folder', 'git'] as const)(
    'finds a duplicate run after a lost acknowledgement although every task is green (%s)',
    async (workspace) => {
      const host = await launchHost({ workspace, client: LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT })

      expect((await host.run()).held).toBe('requirements-unmet')
      host.restart()
      expect((await host.run()).held).toBe('requirements-unmet')
      expect(host.detail().nodes.map(({ state }) => state)).toEqual(['succeeded', 'succeeded'])
      expect(host.detail().landing).toEqual([])
      expect(entry(host, 'R2')).toMatchObject({
        verdict: 'missing',
        reason: 'A lost answer started two runs.',
        findingId: expect.any(String)
      })

      await edit(host, 'src/client.mjs', LAUNCH_CLIENT_ONE_ID)
      await host.run()
      expect(entry(host, 'R2')).toMatchObject({ verdict: 'met', findingId: null })
      expect(host.detail().landing.map(({ rung }) => rung)).toEqual(['files-on-disk'])
      // the corrected file is an input of R2 only, so nobody pays to check the others again
      expect(reviews(host)).toEqual([['R1', 'R2', 'R3'], ['R2']])
    }
  )

  it('keeps unaffected proof and blocks the requirement whose input changed', async () => {
    const host = await launchHost({})
    await tickUntil(host, ingested)
    await host.read()
    const proven = entry(host, 'R2')
    expect(proven?.verdict).toBe('met')

    await edit(host, 'src/server.mjs', `${LAUNCH_SERVER}// reviewed again\n`)
    expect((await host.tick()).action?.kind).toBe('dispatch-reviewer')
    host.restart()
    expect(entry(host, 'R1')).toMatchObject({
      verdict: 'unverified',
      recorded: 'met',
      applicability: 'stale',
      reasons: ['input_changed']
    })
    expect(entry(host, 'R2')).toEqual(proven)
    expect(host.detail().landing).toEqual([])

    await host.run()
    expect(host.detail().landing).toHaveLength(1)
    expect(reviews(host)).toEqual([
      ['R1', 'R2', 'R3'],
      ['R1', 'R3']
    ])

    await edit(host, 'src/server.mjs', LAUNCH_SERVER)
    await host.read()
    expect(entry(host, 'R1')?.applicability).toBe('applies')
  })

  it('keeps a pass for a workspace that moved during the review as history only', async () => {
    let moves = 1
    const host = await launchHost({
      review: async (workspacePath, prompt) => {
        const answer = await reviewLaunches(workspacePath, prompt)
        if (moves > 0) {
          moves -= 1
          await writeWorkspaceFile(
            workspacePath,
            'src/client.mjs',
            LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT
          )
        }
        return answer
      }
    })
    await tickUntil(host, ingested)
    await host.read()
    host.restart()
    expect(entry(host, 'R2')).toMatchObject({ verdict: 'unverified', recorded: 'met' })

    expect((await host.run()).held).toBe('requirements-unmet')
    expect(entry(host, 'R2')?.verdict).toBe('missing')
    expect(host.detail().landing).toEqual([])
  })

  it('refuses a duplicate, unknown or unproven verdict, and reads a left-out one as unverified', async () => {
    const answers: LaunchReview[] = [
      async () => ({
        requirementResults: {
          version: 1,
          approvedRevision: 1,
          results: [passOf('R1'), passOf('R1')]
        }
      }),
      async () => ({
        requirementResults: { version: 1, approvedRevision: 1, results: [passOf('R9')] }
      }),
      async () => ({
        requirementResults: {
          version: 1,
          approvedRevision: 1,
          results: [passOf('R1'), passOf('R2')]
        }
      })
    ]
    const host = await launchHost({
      review: (path, prompt) => (answers.shift() ?? reviewLaunches)(path, prompt)
    })
    const waiting = await host.run()

    expect(waiting).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'dispatch-reviewer', requirementVerification: true, approvalRequired: true }
    })
    const refusals = host.submissions.filter(({ status }) => status !== 'accepted')
    expect(JSON.stringify(refusals)).toMatch(/repeats R1.*names R9/u)
    expect(refusals).toHaveLength(2)
    expect(['R1', 'R2', 'R3'].map((id) => entry(host, id)?.verdict)).toEqual([
      'met',
      'met',
      'unverified'
    ])
    expect(host.detail().landing).toEqual([])

    host.approve(waiting.action)
    await host.run()
    expect(host.detail().landing).toHaveLength(1)
  })

  it('checks a gap again when the fix lands outside the files the review named', async () => {
    const host = await launchHost({ client: LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT })
    expect((await host.run()).held).toBe('requirements-unmet')
    expect(entry(host, 'R2')?.verdict).toBe('missing')

    await edit(host, 'src/server.mjs', LAUNCH_SERVER_ONE_RUN)
    await host.run()
    expect(entry(host, 'R2')).toMatchObject({ verdict: 'met', findingId: null })
    expect(host.detail().landing).toHaveLength(1)
  })

  it('leaves a preservation requirement nobody could check unverified', async () => {
    const host = await launchHost({
      review: async (_path, prompt) =>
        requirementResults(prompt, (id) =>
          id === 'R3' ? { verdict: 'unverified', reason: 'No earlier output to compare.' } : {}
        )
    })

    expect((await host.run()).held).toBe('awaiting-approval')
    expect(host.detail().nodes.every(({ state }) => state === 'succeeded')).toBe(true)
    expect(entry(host, 'R3')).toMatchObject({ verdict: 'unverified', recorded: 'unverified' })
    expect(host.detail().landing).toEqual([])
  })

  it('reports without holding in advisory mode, and spends no extra review', async () => {
    const reviewed = await launchHost({
      mode: 'advisory',
      client: LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT
    })
    await reviewed.run()
    expect(entry(reviewed, 'R2')?.verdict).toBe('missing')
    expect(reviewed.detail().landing).toHaveLength(1)
    expect(reviews(reviewed)).toHaveLength(1)

    const express = await launchHost({ mode: 'advisory', contract: { tier: 'express' } })
    await express.run()
    expect(entry(express, 'R1')).toMatchObject({ verdict: 'unverified', recorded: null })
    expect(express.detail().landing).toHaveLength(1)
    expect(reviews(express)).toEqual([])
  })

  it('waits instead of delivering when an enforced run may not be reviewed', async () => {
    const host = await launchHost({
      contract: { tier: 'express' },
      capabilities: { review: 'off' }
    })
    expect((await host.run()).held).toBe('requirements-unverified')
    expect(reviews(host)).toEqual([])
    expect(host.detail().landing).toEqual([])
  })

  it('verifies an objective that had started to land before anyone verified it', async () => {
    const host = await launchHost({
      workspace: 'git',
      mode: 'advisory',
      contract: { tier: 'express', landingBar: 'committed-local-branch' }
    })
    await tickUntil(host, (action) => action?.kind === 'record-landing')
    const head = await git(host.target.workspacePath, ['rev-parse', 'HEAD'])
    host.setContract({ requirements: { version: 1, mode: 'enforced' } })
    await edit(host, 'src/client.mjs', LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT)

    expect((await host.run()).held).toBe('requirements-unmet')
    expect(await git(host.target.workspacePath, ['rev-parse', 'HEAD'])).toEqual(head)

    await edit(host, 'src/client.mjs', LAUNCH_CLIENT_ONE_ID)
    await host.run()
    expect(host.detail().landing.map(({ rung }) => rung)).toContain('committed-local-branch')
    expect(await git(host.target.workspacePath, ['rev-parse', 'HEAD'])).not.toEqual(head)
  })

  it('looks at the workspace again right before it delivers', async () => {
    let moves = 1
    const host = await launchHost({
      beforeExecute: async (action) => {
        if (action.kind === 'record-landing' && moves > 0) {
          moves -= 1
          await edit(host, 'src/client.mjs', LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT)
        }
      }
    })
    expect((await host.run()).held).toBe('not-landed:requirements-unverified:R2')
    expect((await host.run()).held).toBe('requirements-unmet')
    expect(host.detail().landing).toEqual([])
  })
})

function passOf(id: string) {
  return { id, verdict: 'met', reason: 'Checked.', evidence: [{ kind: 'command', ref: id }] }
}
