// Verified recoveries from other sessions in the same prefix (FAB-73), as shadow retrieval
// cards. The current session never supplies its own examples, and only an attempt whose failure
// tool matches this attempt's failures counts as applicable. Candidates must also share the
// cut's conversation branch, have ended by the cut, and cite no denied output; when denial
// authority is unknown, candidates carrying any output record are excluded instead. A shared
// check name is a strong signature; a shared tool name alone is only partial evidence and
// never supports an action. Granted collections refuse holdout workspaces at admission, so
// collected attempts are live, never validation partitions.

import { isTrajectoryUnknown, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { fingerprintToken } from '../../shared/agent-trajectory/trajectory-token'
import { refKey, scopedAttemptSummaries, publicName } from '../../shared/trajectory-history'
import { TRAJECTORY_HISTORY_LIMITS } from '../../shared/trajectory-history-contract'
import { analyzeAttemptRecovery } from '../../shared/trajectory-similarity'
import type { ShadowAction } from '../../shared/adaptive-shadow/shadow-actions'
import type {
  ShadowRetrievalCard,
  ShadowSubject
} from '../../shared/adaptive-shadow/shadow-snapshot'
import type { TrajectoryScope } from '../../packages/plugin-sdk/trajectory'

type DeniedOutputs = { forEach(callback: (value: string) => void): void } | null | undefined

function recoveryAction(event: TrajectoryEvent | undefined): ShadowAction | { unknown: string } {
  if (event?.type === 'edit') {
    return 'change_approach'
  }
  if (event?.type === 'intervention') {
    return 'continue'
  }
  return { unknown: 'action_not_recorded' }
}

export type RetrievalEvidence = {
  value: { status: 'cards'; cards: ShadowRetrievalCard[] }
  candidates: number
  verified: number
  applicable: number
}

export function retrievalEvidence(
  before: readonly TrajectoryEvent[],
  subject: ShadowSubject,
  cutScope: TrajectoryScope,
  deniedOutputs: DeniedOutputs,
  cutAt: string
): RetrievalEvidence | null {
  if (before.length > TRAJECTORY_HISTORY_LIMITS.maxEventsScanned) {
    return null
  }
  const deniedKnown = deniedOutputs !== null && deniedOutputs !== undefined
  const subjectBranch = typeof cutScope.branch === 'string' ? cutScope.branch : null
  const deniedList: string[] = []
  deniedOutputs?.forEach((value) => deniedList.push(value))
  const denied = new Set(deniedList)
  const { summaries, eventsById } = scopedAttemptSummaries(before, {
    project: subject.project,
    host: subject.host
  })
  const subjectTools = new Set()
  const subjectChecks = new Set()
  for (const event of before) {
    if (
      event.scope.session !== subject.session ||
      event.scope.run !== subject.run ||
      event.scope.attempt !== subject.attempt
    ) {
      continue
    }
    if (
      event.type === 'tool' &&
      event.phase === 'ended' &&
      !isTrajectoryUnknown(event.outcome) &&
      event.outcome === 'failure'
    ) {
      const name = publicName(event.name)
      if (typeof name === 'string') {
        subjectTools.add(name)
      }
    }
    if (event.type === 'check' && event.status === 'failed') {
      const name = publicName(event.check)
      if (typeof name === 'string') {
        subjectChecks.add(name)
      }
    }
  }
  const others = summaries.filter((summary) => !summary.sessions.includes(subject.session))
  const citesAnyOutput = (summary: (typeof summaries)[number]) =>
    summary.steps
      .flatMap((step) => step.events)
      .some((id) => {
        const event = eventsById.get(id)
        return (
          event?.context !== undefined &&
          !isTrajectoryUnknown(event.context) &&
          event.context.result !== undefined
        )
      })
  const citesDenied = (summary: (typeof summaries)[number]) =>
    summary.steps
      .flatMap((step) => step.events)
      .some((id) => {
        const event = eventsById.get(id)
        const output =
          event?.context && !isTrajectoryUnknown(event.context)
            ? event.context.result?.output
            : undefined
        return typeof output === 'string' && denied.has(output)
      })
  const eligible = others.filter(
    (summary) =>
      subjectBranch !== null &&
      typeof summary.branch === 'string' &&
      summary.branch === subjectBranch &&
      typeof summary.endedAt === 'string' &&
      Date.parse(cutAt) >= Date.parse(summary.endedAt) &&
      (deniedKnown ? !citesDenied(summary) : !citesAnyOutput(summary))
  )
  const analyses = eligible.map((summary) => {
    const analysis = analyzeAttemptRecovery(summary, eventsById)
    const tier = analysis.failures.some(
      (failure) =>
        failure.kind === 'check' &&
        typeof failure.name === 'string' &&
        subjectChecks.has(failure.name)
    )
      ? ('applicable' as const)
      : analysis.failures.some(
            (failure) =>
              failure.kind === 'tool' &&
              typeof failure.name === 'string' &&
              subjectTools.has(failure.name)
          )
        ? ('partial' as const)
        : null
    return { summary, analysis, tier }
  })
  const contradictingFor = (action: ShadowAction) =>
    [
      ...new Set(
        analyses
          .filter(
            ({ analysis, tier }) =>
              tier !== null &&
              analysis.verdict === 'failed-intervention' &&
              recoveryAction(eventsById.get(analysis.interventions[0])) === action
          )
          .flatMap(({ analysis }) => [
            ...analysis.failures.flatMap((failure) => failure.events),
            ...analysis.interventions
          ])
      )
    ].slice(0, 16)
  const cards: ShadowRetrievalCard[] = []
  for (const { summary, analysis, tier } of analyses) {
    if (cards.length >= 8) {
      break
    }
    if (analysis.verdict !== 'verified') {
      continue
    }
    if (tier === null) {
      continue
    }
    const session = summary.sessions[0]
    if (session === undefined) {
      continue
    }
    const action = recoveryAction(eventsById.get(analysis.interventions[0]))
    const firstFailure = analysis.failures[0]?.stepIndex ?? -1
    const sources = [
      ...new Set([
        ...analysis.failures.flatMap((failure) => failure.events),
        ...analysis.interventions,
        ...analysis.checks
          .filter((check) => check.status === 'passed' && check.stepIndex > firstFailure)
          .flatMap((check) => check.events)
      ])
    ].slice(0, 16)
    cards.push({
      id: fingerprintToken('retrieval', refKey(summary.ref)),
      project: summary.ref.project,
      sources,
      attempt: {
        host: summary.ref.host,
        session,
        run: summary.ref.run,
        attempt: summary.ref.attempt
      },
      partition: 'live',
      action,
      applicability: tier,
      coverage: summary.gaps.length === 0 && !summary.stepsTruncated ? 'complete' : 'partial',
      successes: 1,
      trials: 1,
      contradicting: typeof action === 'string' ? contradictingFor(action) : []
    })
  }
  if (cards.length === 0) {
    return null
  }
  return {
    value: { status: 'cards', cards },
    candidates: eligible.length,
    verified: cards.length,
    applicable: cards.filter((card) => card.applicability === 'applicable').length
  }
}
