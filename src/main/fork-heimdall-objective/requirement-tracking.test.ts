import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scenariosAcross } from '../../packages/plugin-sdk/scenario-text'
import { makeAttemptFingerprint } from '../../shared/fork-heimdall/attempt-fingerprint'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import {
  REQUIREMENT_FIXTURE_BRIEF,
  REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING,
  REQUIREMENT_FIXTURE_REVISION,
  REQUIREMENT_FIXTURE_SNAPSHOT,
  REQUIREMENT_FIXTURE_TASK_KEYS,
  REQUIREMENT_FIXTURE_UNCOVERED_IDS,
  REQUIREMENT_FIXTURE_WITHHELD_REFERENCES
} from '../../shared/fork-heimdall-objective/requirement-contract-fixtures'
import {
  requirementSnapshot,
  type RequirementMappingReport,
  type RequirementRequest
} from '../../shared/fork-heimdall-objective/requirement-contract'
import { TEST_LEASE } from './action-executor-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { executeApproveRequirements } from './requirement-approval-action'
import {
  createRequirementTrackingHost,
  planTask,
  requirementMapping,
  requirementResults,
  type RequirementTrackingHostOptions,
  type WorkerAnswer
} from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  hosts.splice(0).forEach((host) => host.close())
  await cleanupTemporaryDirectories(temporaryDirectories)
})

const COMPLETE_MAPPING = requirementMapping(1, { csv: ['R1', 'R4'], json: ['R2'], rows: ['R3'] })

type PlannerAnswers = {
  plan: RequirementMappingReport | undefined
  repair?: RequirementMappingReport
}

/** Reviewers approve and implementers report success, so only coverage can hold a run back. */
function cooperativeWorkers(planner: PlannerAnswers): WorkerAnswer {
  return (action, prompt) => {
    switch (action.kind) {
      case 'dispatch-planner':
        return action.plannerMode === 'repair'
          ? {
              repair: { upsertTasks: [], dropTaskKeys: [] },
              assumptions: [],
              requirements: planner.repair
            }
          : {
              plan: REQUIREMENT_FIXTURE_TASK_KEYS.map((taskKey) => planTask(taskKey)),
              assumptions: [],
              ...(planner.plan ? { requirements: planner.plan } : {})
            }
      case 'dispatch-plan-review':
        return { verdict: 'approve', assumptions: [], findings: [], summary: 'Sound plan.' }
      case 'dispatch-node':
        return {
          taskKey: action.taskKey,
          summary: 'Done.',
          filesModified: [],
          criteriaSelfAssessment: [{ criterionIndex: 0, result: 'pass', note: 'Checked.' }]
        }
      default:
        return {
          ...requirementResults(prompt),
          verdict: 'approve',
          criteriaResults: REQUIREMENT_FIXTURE_TASK_KEYS.map((taskKey) => ({
            taskKey,
            criterionIndex: 0,
            result: 'pass',
            note: 'Checked.'
          })),
          summary: 'Every criterion passes.'
        }
    }
  }
}

async function trackingHost(options: Omit<RequirementTrackingHostOptions, 'temporaryDirectories'>) {
  const host = await createRequirementTrackingHost({ ...options, temporaryDirectories })
  hosts.push(host)
  return host
}

type TrackingHost = Awaited<ReturnType<typeof trackingHost>>

async function approveNext(host: TrackingHost): Promise<ObjectiveAction | null> {
  const { action, held } = await host.run()
  expect(held).toBe('awaiting-approval')
  expect(action?.kind).toBe('approve-requirements')
  host.approve(action)
  return (await host.tick()).action
}

function request(host: TrackingHost, change: RequirementRequest) {
  return host.objectiveStore.requirements.request(host.watcherId, host.contract, change)
}

function requirementsOf(host: TrackingHost) {
  const { requirements } = host.detail()
  if (!requirements) {
    throw new Error('This objective does not track requirements')
  }
  return requirements
}

describe('objective requirement tracking on the host', () => {
  it.each(['folder', 'git'] as const)(
    'keeps an omitted obligation open after every task passes, until a repair maps it (%s)',
    async (workspace) => {
      const answers: PlannerAnswers = {
        plan: REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING,
        repair: requirementMapping(1, { csv: ['R1', 'R4'] })
      }
      const host = await trackingHost({
        workspace,
        contract: {
          objectiveText: REQUIREMENT_FIXTURE_BRIEF,
          requirements: { version: 1, mode: 'advisory' }
        },
        answer: cooperativeWorkers(answers)
      })
      await approveNext(host)
      const finished = () => host.detail().nodes.filter((node) => node.state === 'succeeded')
      while (finished().length < 3) {
        expect((await host.tick()).held).toBeUndefined()
      }
      host.restart()

      expect(requirementsOf(host)).toMatchObject({
        complete: false,
        approvedRevision: 1,
        planRevision: 1,
        uncoveredIds: REQUIREMENT_FIXTURE_UNCOVERED_IDS
      })
      const nodes = host.detail().nodes
      const plan = host.objectiveStore.getPlan(nodes[0].revisionId)

      host.setContract({ requirements: { version: 1, mode: 'enforced' } })
      while (!requirementsOf(host).complete) {
        expect((await host.tick()).held).toBeUndefined()
      }
      host.restart()

      const repaired = requirementsOf(host)
      expect(repaired.requirements.map(({ id, taskKeys }) => [id, taskKeys])).toEqual([
        ['R1', ['csv']],
        ['R2', ['json']],
        ['R3', ['rows']],
        ['R4', ['csv']]
      ])
      expect(host.detail().nodes).toEqual(nodes)
      expect(host.objectiveStore.getPlan(nodes[0].revisionId)).toEqual(plan)
      await host.run()
      expect(host.detail().landing.map(({ rung }) => rung)).toEqual(['files-on-disk'])
      expect(host.dispatched.filter(({ action }) => action.kind === 'dispatch-node')).toHaveLength(
        3
      )
    }
  )

  it('returns an incomplete enforced plan once, then waits for a decision', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({ plan: REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING })
    })
    await approveNext(host)
    const waiting = await host.run()

    expect(waiting).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'activate-plan', uncoveredRequirementIds: ['R4'] }
    })
    const planners = host.dispatched.filter(({ action }) => action.kind === 'dispatch-planner')
    expect(planners).toHaveLength(2)
    expect(planners[1].prompt).toContain('No task is mapped to required R4.')
    expect(host.dispatched.some(({ action }) => action.kind === 'dispatch-node')).toBe(false)
  })

  it('runs a plan approved with a known gap, and holds its landing until the scope is decided', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({
        plan: REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING,
        repair: REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING
      })
    })
    await approveNext(host)
    host.approve((await host.run()).action)
    host.restart()

    expect((await host.run()).held).toBe('requirements-uncovered')
    expect(host.detail().nodes.filter((node) => node.state === 'succeeded')).toHaveLength(3)
    expect(host.detail().landing).toEqual([])
    expect(host.dispatched.filter(({ action }) => action.kind === 'dispatch-planner')).toHaveLength(
      2
    )

    request(host, {
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Import checks move to another objective',
      edits: [{ op: 'correct', id: 'R4', required: false }]
    })
    await approveNext(host)
    await host.run()
    expect(host.detail().landing).toHaveLength(1)
  })

  it('asks again when a scope change widens the gap a plan approval was shown', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({ plan: REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING })
    })
    await approveNext(host)
    const { action: shown } = await host.run()
    request(host, {
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Exports must not leave partial files',
      edits: [
        {
          op: 'add',
          text: 'Exports are atomic.',
          kind: 'deliver',
          required: true,
          verification: null
        }
      ]
    })
    host.approve(shown)
    await approveNext(host)

    expect(await host.run()).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'activate-plan', uncoveredRequirementIds: ['R4', 'R5'] }
    })
    expect(host.dispatched.some(({ action }) => action.kind === 'dispatch-node')).toBe(false)
  })

  it('returns an incomplete repair once, then applies the corrected one', async () => {
    const answers: PlannerAnswers = {
      plan: COMPLETE_MAPPING,
      repair: requirementMapping(2, { json: ['R2'], rows: ['R3'] })
    }
    const cooperative = cooperativeWorkers(answers)
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: (action, prompt) => {
        const report = cooperative(action, prompt)
        if (action.kind === 'dispatch-planner' && action.plannerMode === 'repair') {
          answers.repair = requirementMapping(2, { rows: ['R3', 'R5'] })
        }
        return report
      }
    })
    await approveNext(host)
    while (host.detail().revisions.at(-1)?.status !== 'approved') {
      expect((await host.tick()).held).toBeUndefined()
    }
    request(host, {
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Exports must not leave partial files',
      edits: [
        {
          op: 'add',
          text: 'Exports are atomic.',
          kind: 'deliver',
          required: true,
          verification: null
        }
      ]
    })
    await approveNext(host)
    await host.run()

    expect(requirementsOf(host)).toMatchObject({ complete: true, approvedRevision: 2 })
    expect(host.detail().landing).toHaveLength(1)
    const repairs = host.dispatched.filter(
      ({ action }) => action.kind === 'dispatch-planner' && action.plannerMode === 'repair'
    )
    expect(repairs).toHaveLength(2)
    expect(repairs[1].prompt).toContain('No task is mapped to required R5.')
  })

  it('gives a corrected plan a full review, because no reviewer read the one it replaces', async () => {
    const answers: PlannerAnswers = { plan: REQUIREMENT_FIXTURE_INCOMPLETE_MAPPING }
    const cooperative = cooperativeWorkers(answers)
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: (action, prompt) => {
        const report = cooperative(action, prompt)
        if (action.kind === 'dispatch-planner') {
          answers.plan = COMPLETE_MAPPING
        }
        return report
      }
    })
    await approveNext(host)
    await host.run()

    expect(host.detail().landing).toHaveLength(1)
    const review = host.dispatched.find(({ action }) => action.kind === 'dispatch-plan-review')
    expect(review?.action).toMatchObject({ round: 2 })
    expect(review?.prompt).not.toContain('PRIOR BLOCKING FINDINGS')
  })

  it.each([
    ['an unknown requirement', requirementMapping(1, { csv: ['R1', 'R9'] }), 'R9'],
    ['a scope that was never approved', requirementMapping(2, { csv: ['R1'] }), 'never approved']
  ])('refuses a plan mapped to %s', async (_name, mapping, detail) => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({ plan: mapping })
    })
    await approveNext(host)
    expect((await host.run()).held).toBe('not-landed:planner-report-semantic-invalid')
    expect(host.detail().revisions).toEqual([])
    expect(host.submissions).toEqual([
      expect.objectContaining({ status: 'rejected', reason: expect.stringContaining(detail) })
    ])
  })

  it('applies only the exact proposal that was approved', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({ plan: COMPLETE_MAPPING })
    })
    const { action: first } = await host.run()
    expect(first).toMatchObject({
      summary: expect.stringContaining('not captured from the source: objective-text lines 1-1')
    })
    request(host, {
      kind: 'edit',
      version: 1,
      baseRevision: 0,
      reason: 'Rows are out of scope',
      edits: [{ op: 'remove', id: 'R3' }]
    })
    host.approve(first)

    const replaced = await host.run()
    expect(replaced).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'approve-requirements', reducedIds: ['R3'] }
    })
    if (first?.kind !== 'approve-requirements') {
      throw new Error('Expected a requirement approval')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double; the approval action reads only the ledger and the lease from its context.
    const context = {
      ledger: { watcherId: host.watcherId, entries: host.entries },
      lease: TEST_LEASE
    } as unknown as Parameters<typeof executeApproveRequirements>[0]['context']
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double; the approval action reads only the watcher, its project and the contract.
    const binding = {
      enrollment: { watcherId: host.watcherId, repoId: 'repo' },
      contract: host.contract
    } as unknown as Parameters<typeof executeApproveRequirements>[0]['binding']
    expect(
      await executeApproveRequirements({
        action: first,
        binding,
        context,
        objectiveStore: host.objectiveStore
      })
    ).toEqual({ effect: 'not-landed', reason: 'requirement-approval-stale' })
    expect(host.objectiveStore.requirements.approved(host.watcherId)).toBeNull()
  })

  it('asks again when saving an approval failed, instead of waiting for ever', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({ plan: COMPLETE_MAPPING })
    })
    const { action: failed } = await host.run()
    if (failed?.kind !== 'approve-requirements') {
      throw new Error('Expected a requirement approval')
    }
    host.approve(failed)
    host.entries.push({
      eventId: 'failed-save',
      watcherId: host.watcherId,
      atMs: 1,
      origin: 'owner',
      class: 'fact',
      kind: 'attempt',
      attemptId: 'failed-save',
      fingerprint: makeAttemptFingerprint(failed.contentIdentity, failed.kind, failed.evidenceKey),
      action: failed,
      state: 'settled',
      effect: 'not-landed',
      reason: 'database is locked'
    })

    await approveNext(host)
    expect(host.objectiveStore.requirements.approved(host.watcherId)).toMatchObject({ revision: 1 })
  })

  it('keeps approved scope until a reduction or correction is approved, and its history after', async () => {
    const answers: PlannerAnswers = { plan: COMPLETE_MAPPING }
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers(answers)
    })
    await approveNext(host)
    while (host.detail().revisions.at(-1)?.status !== 'approved') {
      expect((await host.tick()).held).toBeUndefined()
    }
    const { requirements } = host.objectiveStore

    const change: RequirementRequest = {
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'JSON is one line per row; the count is not needed',
      edits: [
        { op: 'correct', id: 'R2', text: 'The export command writes one JSON object per line.' },
        { op: 'remove', id: 'R3' },
        {
          op: 'add',
          text: 'Exports are atomic.',
          kind: 'deliver',
          required: false,
          verification: null
        }
      ]
    }
    expect(request(host, change)).toMatchObject({ status: 'proposed', reducedIds: ['R3'] })
    expect(requirementsOf(host)).toMatchObject({ approvedRevision: 1, complete: true })
    host.restart()
    await approveNext(host)

    expect(requirements.approved(host.watcherId, 1)).toMatchObject({
      requirements: REQUIREMENT_FIXTURE_REVISION.requirements,
      sourceDigest: REQUIREMENT_FIXTURE_REVISION.sourceDigest
    })
    expect(host.objectiveStore.requirements.approved(host.watcherId)).toMatchObject({
      revision: 2,
      predecessor: 1,
      projectId: 'repo',
      highestIssuedId: 5,
      approval: { reason: change.reason, actor: { kind: 'approval-command' } },
      retired: [{ id: 'R3', retiredInRevision: 2, supersededBy: null }]
    })
    const corrected = requirementsOf(host)
    expect(corrected).toMatchObject({ complete: false, uncoveredIds: ['R2'], outdatedIds: ['R2'] })
    expect(corrected.requirements.map(({ id, coverage }) => [id, coverage])).toEqual([
      ['R1', 'planned'],
      ['R2', 'outdated'],
      ['R4', 'planned'],
      ['R5', 'uncovered']
    ])
    expect(request(host, change)).toMatchObject({ status: 'refused', reason: 'stale-revision' })
  })

  it('refuses an owner amendment that would drop a planned requirement', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'enforced' }
      },
      answer: cooperativeWorkers({ plan: COMPLETE_MAPPING })
    })
    await approveNext(host)
    while (host.detail().revisions.at(-1)?.status !== 'approved') {
      await host.tick()
    }
    const [{ id: revisionId }] = host.detail().revisions
    const amend = (declared?: readonly string[]) =>
      host.objectiveStore.amendRevision({
        watcherId: host.watcherId,
        revisionId,
        amendedAtMs: 1,
        keepRequirementCoverage: true,
        patch: {
          digest: declared ? 'drop-rows-and-move-r3' : 'drop-rows',
          attestation: 'Rows move into the CSV task',
          upsertTasks: [],
          dropTaskKeys: ['rows']
        },
        ...(declared
          ? {
              requirementMappings: [
                {
                  taskKey: 'csv',
                  criterionIndex: null,
                  requirements: REQUIREMENT_FIXTURE_SNAPSHOT.required.filter(({ id }) =>
                    declared.includes(id)
                  )
                }
              ]
            }
          : {})
      })

    expect(amend()).toEqual({ ok: false, reason: 'drops-requirement-coverage', detail: 'R3' })
    expect(host.detail().nodes).toHaveLength(3)
    expect(amend(['R1', 'R3', 'R4'])).toMatchObject({ ok: true })
    expect(requirementsOf(host).complete).toBe(true)
  })

  it('derives scope from an imported plan and publishes it without the brief', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        existingPlan: '1. Document the export command.\n2. Never overwrite an existing file.\n',
        requirements: { version: 1, mode: 'advisory' }
      },
      answer: cooperativeWorkers({ plan: COMPLETE_MAPPING })
    })
    await approveNext(host)
    host.restart()
    const approved = host.objectiveStore.requirements.approved(host.watcherId)

    expect(approved?.requirements.slice(4)).toMatchObject([
      { id: 'R5', kind: 'deliver', source: { kind: 'imported-plan', range: { startLine: 1 } } },
      { id: 'R6', kind: 'preserve', source: { kind: 'imported-plan', range: { startLine: 2 } } }
    ])
    const withheld = host.objectiveStore.requirements.references(host.watcherId, {
      intent: false,
      sources: []
    })
    expect(withheld?.entries.slice(0, 4)).toEqual(REQUIREMENT_FIXTURE_WITHHELD_REFERENCES.entries)
    expect(JSON.stringify(withheld)).not.toMatch(/export command|objective-text|existing-plan/iu)
  })

  it('keeps a scenario that starts at a heading in one requirement, named by its heading', async () => {
    const heading = [
      '### Scenario: Undo one file',
      '- **Given** Pi edited several files',
      '- **When** you undo one',
      '- **Then** only that file changes'
    ].join('\n')
    const sentence =
      '### SC-2: Keep a later edit\n\nGiven you edited it, when you undo, then yours stays.'
    const list = '### Tasks\n- **SC-9: Later**\n- Document it'
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: `Intro.\n\n${heading}\n\n${sentence}\n\n${list}`,
        requirements: { version: 1, mode: 'advisory' }
      },
      answer: cooperativeWorkers({ plan: undefined })
    })
    await approveNext(host)
    const approved = host.objectiveStore.requirements.approved(host.watcherId)
    expect(approved?.requirements).toMatchObject([
      {
        text: heading,
        source: { itemId: 'title:undo one file', range: { startLine: 3, endLine: 6 } }
      },
      { text: sentence, source: { itemId: 'id:SC-2', range: { startLine: 8, endLine: 10 } } },
      { text: '**SC-9: Later**', source: { itemId: 'title:sc-9' } },
      { text: 'Document it' }
    ])
    expect(
      request(host, {
        kind: 'source',
        version: 1,
        baseRevision: 1,
        reason: 'Reordered',
        source: { kind: 'brief', sourceId: 'objective-text', revision: null },
        text: `${sentence}\n\n${heading}\n\n${list}`
      })
    ).toMatchObject({ status: 'proposed', reducedIds: [] })
    await approveNext(host)
    const reordered = host.objectiveStore.requirements.approved(host.watcherId)
    expect(reordered?.requirements.map(({ id, digest }) => [id, digest])).toEqual(
      approved?.requirements.map(({ id, digest }) => [id, digest])
    )
  })

  it('keeps every scenario of an imported spec the same when its entries move', async () => {
    const spec = readFileSync(
      join(process.cwd(), 'docs/quirk/specs/2026-12-22-undo-turn-preview/logic.md'),
      'utf8'
    )
    const lines = spec.split('\n')
    const [second, third, fourth] = ['SC-2', 'SC-3', 'SC-4'].map((id) =>
      lines.findIndex((line) => line.includes(`**${id}:`))
    )
    const swapped = [
      ...lines.slice(0, second),
      ...lines.slice(third, fourth),
      ...lines.slice(second, third),
      ...lines.slice(fourth)
    ].join('\n')
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: 'Undo Turn',
        existingPlan: spec,
        requirements: { version: 1, mode: 'advisory' }
      },
      answer: cooperativeWorkers({ plan: undefined })
    })
    const approvedScenarios = () => {
      const { requirements } = host.objectiveStore.requirements.approved(host.watcherId) ?? {}
      return new Map(
        scenariosAcross((requirements ?? []).map(({ text }) => text))
          .flat()
          .map(({ id, range: _range, ...content }) => [id, content])
      )
    }
    await approveNext(host)
    const before = approvedScenarios()
    expect(before.size).toBe(23)
    expect([...before.values()].every(({ complete }) => complete)).toBe(true)

    request(host, {
      kind: 'source',
      version: 1,
      baseRevision: 1,
      reason: 'Reordered',
      source: { kind: 'imported-plan', sourceId: 'existing-plan', revision: '2' },
      text: swapped
    })
    await approveNext(host)

    expect(host.objectiveStore.requirements.approved(host.watcherId)?.revision).toBe(2)
    expect(approvedScenarios()).toEqual(before)
  })

  it('stores the published contract fixture for its brief', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: REQUIREMENT_FIXTURE_BRIEF,
        requirements: { version: 1, mode: 'advisory' }
      },
      answer: cooperativeWorkers({ plan: undefined })
    })
    await approveNext(host)
    const approved = host.objectiveStore.requirements.approved(host.watcherId)
    expect(approved).toEqual(REQUIREMENT_FIXTURE_REVISION)
    expect(approved && requirementSnapshot(approved)).toEqual(REQUIREMENT_FIXTURE_SNAPSHOT)
  })

  it('runs an objective that did not opt in exactly as before', async () => {
    const host = await trackingHost({
      workspace: 'folder',
      contract: { objectiveText: REQUIREMENT_FIXTURE_BRIEF },
      answer: cooperativeWorkers({ plan: undefined })
    })
    await host.run()
    expect(host.detail().landing).toHaveLength(1)
    expect(host.detail()).not.toHaveProperty('requirements')
    expect(host.dispatched[0].prompt).not.toMatch(/APPROVED REQUIREMENTS|requirementIds/u)
    expect(host.entries.some((entry) => entry.kind === 'approval')).toBe(false)
  })

  it.each([
    ['enforced', 'requirements-unsupported', 0],
    ['advisory', undefined, 1]
  ] as const)(
    'reports a newer contract as unsupported in %s mode',
    async (mode, held, landings) => {
      const host = await trackingHost({
        workspace: 'folder',
        contract: {
          objectiveText: REQUIREMENT_FIXTURE_BRIEF,
          requirements: { version: 2, mode }
        },
        answer: cooperativeWorkers({ plan: undefined })
      })
      const stopped = await host.run()
      if (held) {
        expect(stopped.held).toBe(held)
      }
      expect(host.detail().landing).toHaveLength(landings)
      expect(requirementsOf(host)).toMatchObject({
        status: 'unsupported',
        unsupportedReason: 'contract-version',
        complete: false
      })
    }
  )
})
