import type {
  RecheckFinding,
  RequirementProof,
  RequirementRecord
} from '../contracts/pipelines-rechecks-v1'
import { bindsMemberContent, type PipelineStage } from '../domain/pipeline-schema'
import type { MemberGateCheckResult, PipelineRunRecord, StageRunState } from '../engine/run-state'
import { NOT_READ } from '../engine/stage-progress-input'
import { savedProof, standingCheckResults } from '../history/stage-completion'
import { checkKey, coveredCriteria } from './stage-records'

const MAX_PROOFS = 64

type Checked = Pick<MemberGateCheckResult, 'memberKey' | 'hostId'>

function checkedMembers({ gateResults }: StageRunState): Checked[] {
  return [
    ...new Map(
      gateResults.map(({ memberKey, hostId }) => [
        JSON.stringify([memberKey, hostId]),
        { memberKey, hostId }
      ])
    ).values()
  ]
}

/** What delivery status counts as each workspace's result now, with its place in `gateResults`. */
function standingResults(state: StageRunState) {
  return standingCheckResults({
    ...state,
    gateResults: state.gateResults.map((result, place) => ({ ...result, place }))
  })
}

function proofOf(
  run: PipelineRunRecord,
  stage: PipelineStage,
  state: StageRunState,
  result: ReturnType<typeof standingResults>[number]
): RequirementProof {
  const said = state.applicability?.[result.memberKey]
  const isRepeat = state.rechecks?.some(
    (recheck) => recheck.result === result.place && recheck.outcome !== 'reused'
  )
  // only the verdict on the stage's own pass names no place, and it says nothing of a repeat.
  const isJudged = said?.result === undefined ? !isRepeat : said.result === result.place
  const { applicability = null, reasons = [] } = (isJudged && said) || {}
  const isCurrent = applicability === null || applicability === 'not-certifying'
  return {
    stageId: stage.id,
    member: { key: result.memberKey, host: result.hostId },
    result:
      applicability === 'applies'
        ? 'passed'
        : isCurrent && result.outcome === 'failed' && !NOT_READ.has(result.reason)
          ? 'failed'
          : 'unverified',
    applicability,
    reasons: reasons.slice(0, 32),
    commit: result.inputFingerprint,
    checkKey: checkKey(run.runId, stage.id, result.place)
  }
}

function stateOf(proofs: readonly RequirementProof[]): RequirementRecord['state'] {
  const isIn = (result: RequirementProof['result']) =>
    proofs.some((proof) => proof.result === result)
  if (isIn('failed')) {
    return isIn('passed') ? 'partial' : 'missing'
  }
  return proofs.length === 0 || isIn('unverified') ? 'unverified' : 'met'
}

/** What the checks say about each approved requirement. A stage that hasn't checked it leaves it open. */
export function requirementRecords(run: PipelineRunRecord): RequirementRecord[] {
  const { requirements } = run
  if (!requirements?.snapshot) {
    return []
  }
  const { source, revision, snapshot } = requirements
  return requirements.criteria.map(({ id }) => {
    const stages = run.definition.stages.filter(
      (stage) => bindsMemberContent(stage) && coveredCriteria(requirements, stage.id).includes(id)
    )
    const proofs = stages.flatMap((stage) => {
      const state = run.stages[stage.id]
      return state ? standingResults(state).map((result) => proofOf(run, stage, state, result)) : []
    })
    // a workspace that joined after the check has no result to list, only what the engine said of it.
    const isUnchecked = stages.some(
      (stage) =>
        proofs.every(({ stageId }) => stageId !== stage.id) ||
        savedProof(stage, run.stages[stage.id]?.applicability) !== 'applies'
    )
    const state = stateOf(proofs)
    return {
      record: 'requirement',
      source,
      snapshot: { id: snapshot.id, revision },
      id,
      state: state === 'met' && isUnchecked ? 'unverified' : state,
      proofs: proofs.slice(0, MAX_PROOFS),
      moreProofs: proofs.length > MAX_PROOFS
    }
  })
}

type Sighting = Pick<RecheckFinding, 'commit' | 'checkKey' | 'at'> & {
  failed: boolean
  isBase?: true
}

/** Every time a check said pass or fail, with the times an earlier pass counted again. */
function sightings(
  run: PipelineRunRecord,
  stage: PipelineStage,
  state: StageRunState,
  { memberKey, hostId }: Checked
): Sighting[] {
  const provesBase =
    stage.gate.kind === 'evidence' && stage.gate.check === 'fails-at-base-passes-now'
  const own = state.gateResults.flatMap((result, index): Sighting[] => {
    if (
      result.memberKey !== memberKey ||
      result.hostId !== hostId ||
      (result.outcome !== 'verified' && result.outcome !== 'failed') ||
      NOT_READ.has(result.reason)
    ) {
      return []
    }
    const seen = {
      commit: result.inputFingerprint,
      checkKey: checkKey(run.runId, stage.id, index),
      at: result.at,
      failed: result.outcome === 'failed'
    }
    // its pass also says that the locked test failed at the base.
    return provesBase && !seen.failed
      ? [
          {
            ...seen,
            commit: state.startingCommitByMember[memberKey] ?? null,
            failed: true,
            isBase: true
          },
          seen
        ]
      : [seen]
  })
  const reused = (state.rechecks ?? []).flatMap((recheck): Sighting[] =>
    recheck.outcome === 'reused' &&
    recheck.memberKey === memberKey &&
    recheck.hostId === hostId &&
    recheck.result !== undefined
      ? [
          {
            commit: recheck.to,
            checkKey: checkKey(run.runId, stage.id, recheck.result),
            at: recheck.startedAt,
            failed: false
          }
        ]
      : []
  )
  return reused.length === 0
    ? own
    : [...own, ...reused].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}

/** The failures each check opened, resolved and reopened, so a repair never hides the first one. */
export function recheckFindings(run: PipelineRunRecord): RecheckFinding[] {
  return run.definition.stages
    .filter((stage) => stage.gate.kind === 'evidence' && bindsMemberContent(stage))
    .flatMap((stage) => {
      const state = run.stages[stage.id]
      return state
        ? checkedMembers(state).flatMap((checked) => {
            const requirements = coveredCriteria(run.requirements, stage.id)
            const member = { key: checked.memberKey, host: checked.hostId }
            let wasFound = false
            let isOpen = false
            return sightings(run, stage, state, checked).flatMap(
              ({ failed, isBase, ...seen }): RecheckFinding[] => {
                // the base stays broken however often a later check passes.
                if (failed === isOpen || (isBase && wasFound)) {
                  return []
                }
                const event = !failed ? 'resolved' : wasFound ? 'reopened' : 'opened'
                isOpen = failed
                wasFound = true
                return [
                  { record: 'finding', event, stageId: stage.id, member, requirements, ...seen }
                ]
              }
            )
          })
        : []
    })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}
