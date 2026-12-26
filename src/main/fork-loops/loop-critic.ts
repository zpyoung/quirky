import { canonicalAgentSessionDigest } from '../../shared/agent-session-mutation-envelope'
import { LOOP_EVIDENCE_SCOPE } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { LoopCritic } from '../../shared/fork-loops/loop-agent-plan'
import { judgeSupportForAgent } from '../../shared/fork-loops/loop-judge-support'
import { CRITIC_SIGNAL_ID } from '../../shared/fork-loops/loop-critic-hold'
import { openFindingsOf } from '../../shared/fork-loops/loop-finding'
import type { LoopCallMeter } from './loop-call-meter'
import type { LoopCriticReply, LoopCriticStore } from './loop-critic-store'
import { buildCriticPrompt } from './loop-critic-prompt'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import type { LoopTargets } from './loop-driver-types'
import {
  createLocalEvaluatorCli,
  EVALUATOR_TIMEOUT_MS,
  evaluatorCliForAgent,
  type LoopEvaluatorCli
} from './loop-evaluator'
import {
  collectRubricArtifacts,
  rubricPromptText,
  type CollectedRubricArtifact
} from './loop-rubric-artifacts'
import { parseRubricAnswers } from './loop-rubric-prompt'
import { askRubricAssessor, type RubricCallResult } from './loop-rubric-runner'
import { checkReports, requirementsOf, treeOfInput } from './loop-rubric-subject'
import type { LoopStore } from './loop-store'

/** All artifacts of one review together. A diff of a whole piece of work outgrows a rubric's limit. */
const CRITIC_ARTIFACTS_MAX_BYTES = 128 * 1024

export type LoopCriticReviewArgs = {
  loop: StoredLoop
  critic: LoopCritic
  objectiveRevision: number
  /** The queue item claim or the whole loop; see `LOOP_EVIDENCE_SCOPE`. */
  scope: string
  /** The last settled iteration of the scope. */
  iteration: StoredIteration
  /** The workspace to review; null when the host could not identify it. */
  input: string | null
  targets: LoopTargets | null
  meter: LoopCallMeter
  signal: AbortSignal
}

type LoopCriticDeps = {
  database: LoopRecordsDatabase
  loops: Pick<LoopStore, 'listIterations'>
  reviews: Pick<LoopCriticStore, 'findings'>
  /** Tests pass a scripted one; no test starts a model. */
  cli?: LoopEvaluatorCli
}

const UNAVAILABLE_TEXT: Record<string, string> = {
  not_found: 'is missing',
  too_large: 'is too large to review',
  check_not_run: 'has no results'
}
const FAILURE_TEXT = {
  'assessor-failed': 'it could not be run',
  'assessor-unparseable': 'its answer could not be read',
  'assessor-aborted': 'it was interrupted',
  'assessor-missed-pictures': 'it could not see the pictures'
} as const satisfies Record<NonNullable<RubricCallResult['failure']>, string>

/** Asking again would find the same, so the loop pauses and names the artifact at once. */
function unreadable(
  { artifacts: selection }: LoopCritic,
  artifacts: readonly CollectedRubricArtifact[]
): string | null {
  const missing = artifacts.find(({ text }) => text === null)
  const selected = selection.find(({ id }) => id === missing?.id)
  if (!missing || !selected) {
    return null
  }
  const names = { text: '', diff: 'The diff', 'test-report': 'The test report', screenshot: '' }
  const name = selected.kind === 'text' ? selected.path : names[selected.kind] || selected.id
  return `${name} ${UNAVAILABLE_TEXT[missing.unavailable ?? ''] ?? "can't be read"}`
}

/**
 * Asks a critic for defects in the finished work, in a new process without tools or a saved session.
 * It sees the requirements, the chosen artifacts and the open findings, and nothing its author said.
 */
export class LoopCriticReviewer {
  private readonly cli: LoopEvaluatorCli

  constructor(private readonly deps: LoopCriticDeps) {
    this.cli = deps.cli ?? createLocalEvaluatorCli()
  }

  /** The reply for `LoopCriticStore.file`, or null when the signal cut it short. */
  async review(args: LoopCriticReviewArgs): Promise<LoopCriticReply | null> {
    const { loop, critic, objectiveRevision, scope, iteration, input, targets, signal } = args
    const { database, reviews } = this.deps
    const requested = { agent: critic.agent, model: critic.model }
    const base = {
      scope,
      objectiveRevision,
      iteration: { n: iteration.n, attempt: iteration.attempt },
      // work from before the plan was set belongs to the session the loop had then
      builderSession: iteration.agentSession ?? 1,
      input
    }
    const unanswered = (failure: string, isUnreadable = false): LoopCriticReply => ({
      ...base,
      subject: canonicalAgentSessionDigest({ artifacts: [] }),
      artifacts: [],
      critic: { ...requested, reportedModel: null },
      outcome: { failure, isUnreadable }
    })
    // a critic that cannot run without tools would see more than the chosen artifacts
    if (!judgeSupportForAgent(critic.agent).judgesWithoutTools) {
      return unanswered('a critic that runs without tools is not available for this agent')
    }
    if (!targets || input === null) {
      return unanswered('the workspace could not be read')
    }
    const requirements = rubricPromptText(requirementsOf({}, { loop, scope }, database))
    if (requirements.trim() === '') {
      return unanswered('The task is empty', true)
    }
    const artifacts = await collectRubricArtifacts(critic.artifacts, {
      workspace: targets.workspace,
      trees: { before: this.treeBeforeWork(loop.id, scope), after: treeOfInput(input) },
      checks: checkReports({ loop, scope }, { iteration: base.iteration, input }, [], database),
      maxTotalBytes: CRITIC_ARTIFACTS_MAX_BYTES
    })
    if (signal.aborted) {
      return null
    }
    const problem = unreadable(critic, artifacts)
    if (problem !== null) {
      return unanswered(problem, true)
    }
    const open = openFindingsOf(reviews.findings(loop.id), { scope, objectiveRevision })
    const paid = await args.meter.run(
      {
        kind: 'reviewer',
        signalId: CRITIC_SIGNAL_ID,
        timeoutMs: EVALUATOR_TIMEOUT_MS,
        agent: critic.agent
      },
      (grant) =>
        askRubricAssessor({
          cli: this.cli,
          binary: evaluatorCliForAgent(critic.agent),
          model: critic.model,
          buildPrompt: (nonce) => buildCriticPrompt({ nonce, requirements, artifacts, open }),
          readAnswers: parseRubricAnswers,
          grant,
          signal
        })
    )
    if (signal.aborted) {
      return null
    }
    if (!paid.ok) {
      return unanswered(`the budget refused it: ${paid.refusal}`)
    }
    const { answers, failure, model } = paid.value
    return {
      ...base,
      subject: canonicalAgentSessionDigest({
        artifacts: artifacts.map(({ id, digest }) => ({ id, digest }))
      }),
      artifacts,
      critic: { ...requested, reportedModel: model },
      outcome:
        answers === null
          ? { failure: FAILURE_TEXT[failure ?? 'assessor-failed'], isUnreadable: false }
          : { answer: answers }
    }
  }

  /** The state before this work's first prompt, so the diff shows all of the work. */
  private treeBeforeWork(loopId: string, scope: string): string | null {
    const first = this.deps.loops
      .listIterations(loopId)
      .find(
        ({ queueClaim, promptSent }) =>
          promptSent !== '' && (scope === LOOP_EVIDENCE_SCOPE || queueClaim === scope)
      )
    return first?.treeBefore ?? null
  }
}
