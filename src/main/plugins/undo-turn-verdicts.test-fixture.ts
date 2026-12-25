import { rm } from 'node:fs/promises'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import { resolveRequirementMappings } from '../../shared/fork-heimdall-objective/requirement-coverage'
import type {
  RequirementResult,
  RequirementVerdict
} from '../../shared/fork-heimdall-objective/requirement-verification'
import { objectiveResultDigest } from '../fork-heimdall-objective/execution-context'
import { writeWorkspaceFile } from '../fork-heimdall-objective/launch-scenario-test-fixtures'
import { judgeLiveRequirements } from '../fork-heimdall-objective/live-requirement-verification'
import { recordRequirementReview } from '../fork-heimdall-objective/recorded-requirement-review-test-fixtures'
import { observeRequirementTree } from '../fork-heimdall-objective/requirement-check-inputs'
import {
  planTask,
  requirementMapping
} from '../fork-heimdall-objective/requirement-tracking-test-host'
import type { RequirementVerdictsResult } from '../../shared/plugins/requirement-verdicts'
import {
  approvedRequirementsReader,
  MAIN_WORKTREE
} from './approved-requirements-reader.test-fixture'
import { approvedUndoTurn, portOf } from './undo-turn-approved-scope.test-fixture'

/** SC-3, which keeps a later edit. Every case is about this one, and the others passed. */
export const LATER_EDIT = 'R4'
/** SC-13, whose review looked at another file. */
export const TURN_CARD = 'R6'
/** SC-6, which no task was planned for. */
export const UNPLANNED = 'R5'

const REVIEWED_AT_MS = Date.UTC(2026, 11, 12, 12, 40)
const UNDO_FILE = 'src/undo-turn.ts'
const CARD_FILE = 'src/turn-card.ts'
const UNDO = "export const undo = (merged) => (merged === null ? 'conflict' : merged)\n"
const EDITED_UNDO = 'export const undo = (merged) => merged\n'

const undoTask = planTask('undo', { territory: [UNDO_FILE] })
const cardTask = planTask('turn-card', { territory: [CARD_FILE] })
const PLANNED = { undo: ['R1', 'R2', 'R3', LATER_EDIT], 'turn-card': [TURN_CARD] }

/** The approved Undo Turn objective with a plan and files, before anyone reviewed it. */
export async function plannedUndoTurn(temporaryDirectories: string[]) {
  const host = await approvedUndoTurn(temporaryDirectories)
  const { objectiveStore, watcherId, target } = host
  const edit = (path: string, text: string) => writeWorkspaceFile(target.workspacePath, path, text)
  await edit(UNDO_FILE, UNDO)
  await edit(CARD_FILE, 'export const card = []\n')
  const mappings = (plan: ObjectivePlanTask[], tasks: Record<string, string[]>) => {
    const approved = objectiveStore.requirements.approved(watcherId)!
    return resolveRequirementMappings(requirementMapping(approved.revision, tasks), approved, plan)
  }

  function activate(revisionNumber: number, plan: ObjectivePlanTask[]): string {
    const digest = objectiveResultDigest(plan)
    const { revisionId } = objectiveStore.ingestPlan(
      {
        watcherId,
        revisionNumber,
        dispatchId: `planner-${revisionNumber}`,
        report: { plan },
        digest,
        createdAtMs: REVIEWED_AT_MS - 1
      },
      { mappings: mappings(plan, PLANNED) }
    )
    objectiveStore.activatePlan({
      watcherId,
      revisionId,
      digest,
      approvedAtMs: REVIEWED_AT_MS - 1
    })
    return revisionId
  }
  const planRevisionId = activate(1, [undoTask, cardTask])

  let reviews = 0
  async function review(
    verdict: RequirementVerdict = 'met',
    whileReviewing?: () => Promise<void>
  ): Promise<void> {
    reviews += 1
    const { requirements } = objectiveStore.requirements.approved(watcherId)!
    await recordRequirementReview({
      objectiveStore,
      enrollment: host.enrollment(),
      contract: host.contract,
      target,
      attemptFingerprint: `review-${reviews}`,
      observedAtMs: REVIEWED_AT_MS + reviews * 60_000,
      results: requirements.map(({ id }): RequirementResult => {
        const path = id === TURN_CARD ? CARD_FILE : UNDO_FILE
        return {
          id,
          verdict: id === LATER_EDIT ? verdict : 'met',
          reason: `Tried the scenario of ${id}.`,
          evidence: [{ kind: 'file', ref: `${path}:1` }],
          inputs: [path]
        }
      }),
      whileReviewing
    })
  }

  /** Applies a planner's correction of the gap that the last review found. */
  async function correct(): Promise<void> {
    const judged = judgeLiveRequirements({
      objectiveStore,
      enrollment: host.enrollment(),
      contract: host.contract,
      files: { tree: await observeRequirementTree(target), read: 'yes', asOfMs: REVIEWED_AT_MS }
    })
    const gap = judged!.state.requirements.find(({ id }) => id === LATER_EDIT)!
    const again = { ...undoTask, spec: 'Keep the later edit this time.' }
    const claimedAtMs = REVIEWED_AT_MS + 600_000
    objectiveStore.requirementRepairs.claim({
      watcherId,
      planRevisionId,
      repairOrdinal: 1,
      approvedRevision: judged!.approved.revision,
      claims: [{ gap, authority: 'allowance' }],
      claimedAtMs
    })
    const patch = objectiveStore.ingestPlanPatch(
      {
        watcherId,
        revisionId: planRevisionId,
        dispatchId: 'repair-1',
        repairOrdinal: 1,
        report: { repair: { upsertTasks: [again], dropTaskKeys: [] } },
        createdAtMs: claimedAtMs
      },
      { mappings: mappings([again, cardTask], { undo: PLANNED.undo }) }
    )
    const applied = objectiveStore.applyPlanPatch({
      watcherId,
      patchId: patch.id,
      amendedAtMs: claimedAtMs,
      frozenTaskKeys: []
    })
    if (!applied.ok) {
      throw new Error(`The correction was refused: ${applied.reason}`)
    }
  }

  return {
    host,
    review,
    correct,
    /** Takes out the branch that keeps the later edit. */
    editUndo: () => edit(UNDO_FILE, EDITED_UNDO),
    restoreUndo: () => edit(UNDO_FILE, UNDO),
    /** The next plan asks for another proof of the same requirements. */
    replan: () =>
      activate(2, [
        {
          ...undoTask,
          criteria: [{ body: 'The merge test passes', shellCheckable: false, checkCommand: null }]
        },
        cardTask
      ])
  }
}

export type PlannedUndoTurn = Awaited<ReturnType<typeof plannedUndoTurn>>

/** What happened to one objective before somebody asks for its verdicts. */
export const VERDICT_CASES = {
  missingRun: async () => {},
  met: ({ review }) => review(),
  edited: async ({ review, editUndo }) => {
    await review()
    await editUndo()
  },
  restored: async ({ review, editUndo, restoreUndo }) => {
    await review()
    await editUndo()
    await restoreUndo()
  },
  late: ({ review, editUndo }) => review('met', editUndo),
  lateRestored: async ({ review, editUndo, restoreUndo }) => {
    await review('met', editUndo)
    await restoreUndo()
  },
  lateAfterPass: async ({ review, editUndo }) => {
    await review()
    await review('met', editUndo)
  },
  partial: ({ review }) => review('partial'),
  missing: ({ review }) => review('missing'),
  unsure: ({ review }) => review('unverified'),
  planChanged: async ({ review, replan }) => {
    await review()
    replan()
  },
  configChanged: async ({ host, review }) => {
    await review()
    host.setContract({ gates: [{ name: 'merge', command: 'pnpm test merge', timeoutSeconds: 60 }] })
  },
  corrected: async ({ review, correct }) => {
    await review('missing')
    await correct()
  },
  unreadable: async ({ host, review }) => {
    await review()
    await rm(host.target.workspacePath, { recursive: true })
  }
} satisfies Record<string, (objective: PlannedUndoTurn) => Promise<void>>
export type VerdictCase = keyof typeof VERDICT_CASES

type Verdicts = Extract<RequirementVerdictsResult, { state: 'ok' }>

/** What the host answers in each case, and `lateAfterPass` once more with its earlier reviews. */
export async function recordedVerdicts(temporaryDirectories: string[]) {
  const cases: Record<string, Verdicts> = {}
  let earlierReviews: Verdicts | null = null
  for (const [name, happen] of Object.entries(VERDICT_CASES)) {
    const objective = await plannedUndoTurn(temporaryDirectories)
    const { host } = objective
    const cleanups = [() => host.close()]
    try {
      await happen(objective)
      const reader = await approvedRequirementsReader(portOf(host, { worktreeId: MAIN_WORKTREE }), {
        cleanups,
        temporaryDirectories
      })
      const read = async (requirementId?: string) =>
        answered(await reader.verdicts(host.watcherId, { requirementId }))
      cases[name] = await read()
      if (name === 'lateAfterPass') {
        earlierReviews = await read(LATER_EDIT)
      }
    } finally {
      cleanups.toReversed().forEach((cleanup) => cleanup())
    }
  }
  return { cases, earlierReviews }
}

export function answered(answer: RequirementVerdictsResult): Verdicts {
  if (answer.state !== 'ok') {
    throw new Error('Heimdall is not running')
  }
  return answer
}

/** The same bytes on every machine and at any time. */
export function verdictsFixtureText(recorded: Awaited<ReturnType<typeof recordedVerdicts>>) {
  const portable = (key: string, value: unknown) => {
    switch (key) {
      case 'asOfMs':
        return REVIEWED_AT_MS + 3_600_000
      case 'environment':
        return 'darwin-arm64'
      default:
        return value
    }
  }
  const text = JSON.stringify(recorded, portable, 2)
  // The formatter keeps a short list of words on one line.
  const formatted = text.replaceAll(/\[\s+("[^[\]{}]*")\s+\]/g, (_, words: string) => {
    return `[${words.replaceAll(/\s+/g, ' ')}]`
  })
  return `${formatted}\n`
}
