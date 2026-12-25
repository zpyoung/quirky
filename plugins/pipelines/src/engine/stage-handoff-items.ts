import {
  boundHandoffSummary,
  handoffResourceItem,
  handoffTextItem,
  type HandoffItem,
  type HandoffResourceFound,
  type HandoffResourceRef
} from '@quirky/plugin-sdk/handoff'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage, StageHandoff } from '../domain/pipeline-schema'
import type { StageSide } from '../domain/stage-sides'
import { latestTest, lockedTestNote, needsDeclaredTest } from '../gates/declared-test'
import { evidenceGateCommand, isAuthorVerdict } from '../gates/gate-member-results'
import { redactDiagnostic } from '../history/usage-cost-rollup'
import { sha256Hex } from '../store/pipelines-db'
import { currentBrokenProof } from './broken-proof'
import type {
  PipelineRunRecord,
  StageDecisionRecord,
  StageRunState,
  StageSessionBinding
} from './run-state'
import { earlierSessions, wasLost } from './stage-handoff-rule'
import { sendsBack } from './stage-owner-answers'

/** The commit a check read, which is what a failure it found is about. */
export function commitInput(oid: string | null): string | null {
  return oid === null ? null : `commit:${oid}`
}

function textItem(
  id: string,
  kind: string,
  label: string,
  text: string,
  evidence: Partial<Pick<HandoffItem, 'appliesTo' | 'verifiedBy'>> = {}
): HandoffItem {
  return handoffTextItem({ id, kind, label, text, digest: sha256Hex(text), ...evidence })
}

/** For what an agent wrote; it may have quoted a token it used. */
function withoutCredentials(text: string): string {
  return redactDiagnostic(text, Number.POSITIVE_INFINITY)
}

/** Other answers are not the owner's words, so they are never passed on as such. */
function ownerReply({ reply, settledBy }: StageDecisionRecord): string | undefined {
  return settledBy === 'owner' || settledBy === 'paired-device' ? reply : undefined
}

const ENDS_THE_STAGE: Record<string, true> = { approve: true, accept: true, skip: true, stop: true }

/** Once its rejection is recorded, a reviewer has used what it was told, even if it then ended. */
function hadRejected({ verdicts }: StageRunState, { handoff }: StageSessionBinding): boolean {
  const own = verdicts.findLast(({ handoffId }) => handoffId && handoffId === handoff?.id)
  return own?.status === 'fail'
}

/** What was answered that no session on this side has been given yet, apart from one that was lost. */
export function undeliveredAnswers(
  state: StageRunState,
  memberKey: string | null,
  side: StageSide
): StageDecisionRecord[] {
  const delivered = new Set(
    earlierSessions(state, memberKey, side)
      .filter((session) => !wasLost(state, session) || hadRejected(state, session))
      .flatMap((session) => session.handoff?.steering ?? [])
  )
  return state.decisions.filter(
    (decision) =>
      decision.state === 'settled' &&
      !delivered.has(decision.decisionId) &&
      (decision.notApplied || !Object.hasOwn(ENDS_THE_STAGE, decision.optionId ?? ''))
  )
}

function failedChecks(state: StageRunState, memberKey: string): HandoffItem[] {
  const broken = currentBrokenProof(state)
    .filter((proof) => proof.memberKey === memberKey)
    .map((proof) => {
      const text = [
        proof.diagnostic || proof.reason,
        ...(proof.requirements.length > 0
          ? [`Requirements it affects: ${proof.requirements.join(', ')}`]
          : [])
      ].join('\n')
      const appliesTo = commitInput(proof.inputFingerprint)
      const id = `broken-${proof.stageId}`
      // nothing ran for it, so it is a check still to satisfy and no failure anyone saw.
      return proof.reason === 'proof_unconfirmed'
        ? textItem(id, 'test-reference', `${proof.stageId} could not be confirmed`, text, {
            appliesTo
          })
        : textItem(id, 'verified-failure', `${proof.stageId} no longer passes`, text, {
            verifiedBy: 'pipeline-gate',
            appliesTo
          })
    })
  const failed = state.gateResults.flatMap((result, index) =>
    result.memberKey === memberKey &&
    result.attempt === state.attempts &&
    result.outcome === 'failed' &&
    (result.check !== 'reviewer' || result.reason === 'workspace_dirty')
      ? [
          textItem(
            `check-${index}`,
            'verified-failure',
            `The ${result.check} check failed`,
            result.diagnostic || result.reason,
            { verifiedBy: 'pipeline-gate', appliesTo: commitInput(result.inputFingerprint) }
          )
        ]
      : []
  )
  return [...failed, ...broken]
}

/** Splits the last review by whether a session other than the author is known to have written it. */
function lastRejection(run: PipelineRunRecord, state: StageRunState, memberKey: string) {
  const verdict = state.verdicts.findLast((entry) => entry.memberKey === memberKey)
  if (verdict?.status !== 'fail') {
    return { verified: [], unverified: null }
  }
  const findings =
    verdict.findingKeys.length > 0 ? `\nFound: ${verdict.findingKeys.join(', ')}` : ''
  const text = withoutCredentials(`${verdict.summary}${findings}`.trim()) || 'The review failed.'
  const reviewer = state.sessions.find(({ handoff }) => handoff && handoff.id === verdict.handoffId)
  const independent =
    !isAuthorVerdict(state, run.authorSessionIds, verdict) &&
    (verdict.independenceUnchecked ? reviewer?.role === 'check' && !reviewer.taintedAsAuthor : true)
  return independent && verdict.reviewedHeadOid !== null
    ? {
        verified: [
          textItem('review', 'verified-failure', 'The review failed', text, {
            verifiedBy: 'stage-reviewer',
            appliesTo: commitInput(verdict.reviewedHeadOid)
          })
        ],
        unverified: null
      }
    : { verified: [], unverified: `The last review failed: ${text}` }
}

function notesBefore(run: PipelineRunRecord, stage: PipelineStage): string | null {
  const index = run.definition.stages.findIndex(({ id }) => id === stage.id)
  return (
    run.definition.stages
      .slice(0, index + 1)
      .map(({ id }) => run.stages[id]?.handoffNote?.trim())
      .findLast(Boolean) ?? null
  )
}

function testReferences(
  run: PipelineRunRecord,
  stage: PipelineStage,
  state: StageRunState,
  memberKey: string,
  side: StageSide
) {
  // an earlier agent of this stage chose this test, and a new one declares its own.
  const isOwnTest = state.declaredTest !== null
  const isOwnLock = isOwnTest && state.lockedTest !== null
  const isReviewer = side === 'check'
  const { gate } = stage
  const command = gate.kind === 'evidence' ? evidenceGateCommand(gate, state, memberKey) : null
  // an agent that declares a test isn't held to an earlier one.
  const declaresTest = needsDeclaredTest(stage, state)
  const locked =
    !declaresTest || (isReviewer && isOwnLock) ? latestTest(run, stage, 'lockedTest') : null
  return [
    ...((isReviewer || !isOwnTest) && command?.command && command.command !== locked?.command
      ? [
          textItem(
            'gate-command',
            'test-reference',
            'Stage check',
            `This stage's check runs: ${command.command}${command.cwd ? ` in ${command.cwd}` : ''}`
          )
        ]
      : []),
    ...(locked
      ? [
          textItem(
            'locked-test',
            declaresTest ? 'test-reference' : 'constraint',
            'Locked test',
            lockedTestNote(locked)
          )
        ]
      : [])
  ]
}

/** Files earlier stages wrote, named at the commit that holds them. */
function stageInputs(run: PipelineRunRecord, stage: PipelineStage, input: string | null) {
  return stage.inputs.flatMap((ref, index): HandoffItem[] => {
    const source = run.definition.stages.find(({ id }) => id === ref.stageId)
    const path = source?.outputs.find(({ key }) => key === ref.output)?.path
    if (!path) {
      return []
    }
    const digest = sha256Hex(JSON.stringify([path, input]))
    return [
      {
        ...textItem(`input-${index}`, 'artifact', `${ref.output} from ${ref.stageId}`, ''),
        digest,
        held: {
          digest: input === null ? null : digest,
          text: null,
          reference: path,
          problem: null
        }
      }
    ]
  })
}

/** Everything a new session of this stage could be given; the policy decides what it does get. */
export async function gatherStageHandoffItems(args: {
  run: PipelineRunRecord
  stage: PipelineStage
  state: StageRunState
  member: ScopeMember
  side: StageSide
  config: StageHandoff
  instructions: string
  steering: readonly StageDecisionRecord[]
  input: string | null
  uncommitted: boolean
  readResource(ref: HandoffResourceRef): Promise<HandoffResourceFound | null>
}): Promise<HandoffItem[]> {
  const { run, stage, state, member, input } = args
  const review = lastRejection(run, state, member.memberKey)
  const note = notesBefore(run, stage)
  // redacted before the summary is cut, so a token can't lose the part that gives it away.
  const notes = [note && withoutCredentials(note), review.unverified].filter(
    (text) => text !== null
  )
  const { goal, acceptanceCriteria } = run.handoffTask ?? {}
  return [
    textItem('goal', 'goal', 'Goal', goal ? `The owner wants:\n${goal}` : ''),
    textItem('stage', 'instruction', 'Stage', args.instructions),
    textItem('workspace', 'scope', 'Workspace', `Work only in ${member.label}`),
    ...(acceptanceCriteria
      ? [textItem('acceptance-criteria', 'constraint', 'Acceptance criteria', acceptanceCriteria)]
      : []),
    ...(args.uncommitted
      ? [
          textItem(
            'uncommitted-changes',
            'constraint',
            'Uncommitted changes',
            "The workspace has uncommitted changes no check has read. They may be the owner's, so keep them."
          )
        ]
      : []),
    ...args.steering.flatMap((decision) => {
      const reply = ownerReply(decision)
      const text = reply ?? (sendsBack(decision) ? 'The owner sent this stage back.' : null)
      return text === null
        ? []
        : [
            textItem(
              decision.decisionId,
              'steering',
              'Owner',
              decision.notApplied
                ? `The owner approved this stage before its work changed, so that approval doesn't count. They wrote:\n${text}`
                : text
            )
          ]
    }),
    ...testReferences(run, stage, state, member.memberKey, args.side),
    ...failedChecks(state, member.memberKey),
    ...review.verified,
    ...stageInputs(run, stage, input),
    ...(await Promise.all(
      (args.config.resources ?? []).map(async (ref, index) =>
        handoffResourceItem(
          `resource-${index}`,
          ref,
          await args.readResource(ref).catch(() => null)
        )
      )
    )),
    ...(notes.length > 0
      ? [textItem('notes', 'summary', 'Notes', boundHandoffSummary(notes.join('\n\n')))]
      : [])
  ]
}
