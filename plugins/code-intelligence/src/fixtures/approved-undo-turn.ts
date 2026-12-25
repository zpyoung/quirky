import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ApprovedRequirementsContext,
  ObjectiveRequirementsStatus,
  RequirementObjective,
  RequirementVerdict
} from '@quirky/plugin-sdk'

type Answer<Name extends keyof ApprovedRequirementsContext> = Extract<
  Awaited<ReturnType<ApprovedRequirementsContext[Name]>>,
  { state: 'ok' }
>

export type VerdictCase =
  | 'missingRun'
  | 'met'
  | 'edited'
  | 'restored'
  | 'late'
  | 'lateRestored'
  | 'lateAfterPass'
  | 'partial'
  | 'missing'
  | 'unsure'
  | 'planChanged'
  | 'configChanged'
  | 'corrected'
  | 'unreadable'

type RecordedScope = 'undo-turn' | 'prompt-once'

const recorded = (folder: RecordedScope, name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, folder, name), 'utf8'))

/** Written by a host test from a real objective, in the order the owner approved the revisions. */
const recordedScope = (
  folder: RecordedScope
): { list: Answer<'list'>; revisions: Answer<'read'>[] } => recorded(folder, 'approved-scope.json')
const objectiveOf = ({ list }: ReturnType<typeof recordedScope>) => list.objectives[0]!.objectiveId
export const UNDO_OBJECTIVE = objectiveOf(recordedScope('undo-turn'))

/** The requirement whose verdict each recorded case is about. */
const REVIEWED = 'R4'

/** What Heimdall really answered in each case, about the third revision of Undo Turn. */
export const RECORDED_VERDICTS: {
  cases: Record<VerdictCase, Answer<'verdicts'>>
  earlierReviews: Answer<'verdicts'>
} = recorded('undo-turn', 'verdicts.json')

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** The recorded verdict, or what is left of it after the owner approved other words. */
function verdictOn(
  { id, digest: wording, required }: Pick<RequirementVerdict, 'id' | 'digest' | 'required'>,
  verdict: RequirementVerdict | undefined
): RequirementVerdict {
  if (verdict?.digest === wording) {
    return verdict
  }
  const reviewed = verdict?.evidenceId ? verdict : undefined
  return {
    id,
    digest: wording,
    required,
    planned: verdict?.planned === 'planned' ? 'outdated' : (verdict?.planned ?? 'uncovered'),
    verdict: 'unverified',
    recorded: reviewed?.recorded ?? null,
    late: reviewed?.late ?? false,
    applicability: reviewed ? 'stale' : 'unavailable',
    reasons: [reviewed ? 'requirement_changed' : 'missing_result'],
    inputDigest: reviewed?.inputDigest ?? null,
    evidenceId: reviewed?.evidenceId ?? null,
    tested: reviewed?.tested ?? null
  }
}

export const approvedUndoTurn = () => approvedObjective('undo-turn')

/** What the same reviews leave behind when they are about the one requirement of an objective. */
function verdictsOfOnly(
  verdicts: readonly RequirementVerdict[],
  { id, digest: wording }: Pick<RequirementVerdict, 'id' | 'digest'>
): RequirementVerdict[] {
  return verdicts
    .filter((verdict) => verdict.id === REVIEWED)
    .map((verdict) => ({ ...verdict, id, digest: wording }))
}

/** Stands in for the host's approved requirements of one objective. */
export function approvedObjective(folder: RecordedScope) {
  const scope = recordedScope(folder)
  const objective = objectiveOf(scope)
  const state = {
    running: true,
    listed: true,
    status: 'approved' as ObjectiveRequirementsStatus['status'],
    revision: 1,
    revisions: scope.revisions,
    /** The workspace that the objective runs in. Null once its worktree was removed. */
    workspaceId: null as string | null,
    ended: false,
    /** Other objectives of the project, which nobody can read here. */
    others: [] as RequirementObjective[],
    /** What the independent reviews left behind. */
    reviews: 'missingRun' as VerdictCase,
    /** Runs before each read answers, so that a test can change something halfway. */
    beforeRead: null as (() => void) | null,
    /** Runs while the verifier reads the workspace. What it changes is part of the answer. */
    whileVerifying: null as (() => void | Promise<void>) | null,
    verified: 0
  }
  const approved = (revision = state.revision) =>
    state.revisions.find((one) => one.revision === revision)

  function status(): ObjectiveRequirementsStatus {
    const { revision, sourceDigest } = approved()!
    return state.status === 'approved'
      ? { status: 'approved', revision, sourceDigest, changePending: false, sourceChanged: false }
      : {
          status: state.status,
          revision: null,
          sourceDigest: null,
          changePending: state.status === 'awaiting-approval',
          sourceChanged: false
        }
  }

  const approvedRequirements: ApprovedRequirementsContext = {
    async list() {
      return state.running
        ? {
            state: 'ok',
            objectives: state.listed
              ? [
                  {
                    objectiveId: objective,
                    workspaceId: state.workspaceId,
                    ended: state.ended,
                    ...status()
                  },
                  ...state.others
                ]
              : [],
            cursor: null
          }
        : { state: 'unavailable' }
    },
    async read({ objectiveId, revision }) {
      if (!state.running) {
        return { state: 'unavailable' }
      }
      state.beforeRead?.()
      if (!state.listed || objectiveId !== objective) {
        throw new Error('scope_denied')
      }
      const known = { state: 'ok' as const, objectiveId, cursor: null }
      if (state.status !== 'approved') {
        return { ...known, ...status(), current: true, requirements: [] }
      }
      const found = approved(revision)
      if (!found) {
        throw new Error('revision_not_found')
      }
      return { ...found, sourceChanged: false, current: found.revision === state.revision }
    },
    async verdicts({ objectiveId, requirementId }) {
      if (!state.running) {
        return { state: 'unavailable' }
      }
      state.verified += 1
      await state.whileVerifying?.()
      if (!state.listed || objectiveId !== objective) {
        throw new Error('scope_denied')
      }
      const { asOfMs, workspaceRead, requirements } = RECORDED_VERDICTS.cases[state.reviews]
      const recorded =
        folder === 'undo-turn'
          ? requirements
          : verdictsOfOnly(requirements, approved()!.requirements[0]!)
      const known = new Map(recorded.map((one) => [one.id, one]))
      const wanted = state.status === 'approved' ? approved()!.requirements : []
      return {
        state: 'ok',
        objectiveId,
        workspaceId: state.workspaceId,
        ...status(),
        asOfMs,
        workspaceRead,
        requirements: wanted
          .filter(({ id }) => requirementId === undefined || id === requirementId)
          .map((one) => verdictOn(one, known.get(one.id))),
        ...(requirementId === undefined
          ? {}
          : {
              history:
                state.reviews === 'lateAfterPass' &&
                requirementId === REVIEWED &&
                folder === 'undo-turn'
                  ? RECORDED_VERDICTS.earlierReviews.history!
                  : { entries: [], earlierOmitted: 0 }
            })
      }
    }
  }

  /** The owner approves the same requirements with other words. Null takes one out. */
  function approve(edit: (text: string, id: string) => string | null): number {
    const revision = Math.max(...state.revisions.map((one) => one.revision ?? 0)) + 1
    const requirements = approved()!.requirements.flatMap((one) => {
      const text = edit(one.text, one.id)
      return text === null
        ? []
        : [text === one.text ? one : { ...one, text, digest: digest([text, one.kind]) }]
    })
    state.revisions.push({
      ...approved()!,
      revision,
      sourceDigest: digest(requirements),
      requirements
    })
    state.revision = revision
    return revision
  }

  return { objectiveId: objective, state, approvedRequirements, approve }
}
