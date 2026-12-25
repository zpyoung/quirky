import { z } from 'zod'
import { forPairedDevice } from '../../packages/plugin-sdk/paired-text'
import type {
  BehaviorReview,
  ObservedRunResults
} from '../../shared/behavior-review/behavior-review'
import { observedRunLines } from '../../shared/behavior-review/requirement-text'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { saysWhy, type AskAnalyzer, type BehaviorComparison } from './behavior-comparison'
import { shortened } from './one-line-text'
import { ENGLISH_REQUIREMENT_WORDS } from './requirement-words'

const MAX = { findings: 3, name: 80, text: 1_500 } as const
const COMMIT_LETTERS = 7
/** The verdicts are there by then, and they don't wait longer for this. */
const READ_MS = 10_000
/** Somebody waits for the whole comparison meanwhile. */
const STANDING_MS = 1_000
const count = z.number().int().nonnegative()

const driftAnswer = z.object({
  status: z.literal('ok'),
  scenarios: z.array(
    z.object({
      insufficient: z.array(z.object({ reason: z.string(), approvalId: z.string().optional() })),
      runs: z.array(
        z.object({
          approvalId: z.string(),
          build: z.object({ kind: z.string(), digest: z.string() })
        })
      )
    })
  ),
  findings: z.array(
    z.object({
      scenarioId: z.string(),
      expected: z.object({ title: z.string() }),
      observed: z.object({
        run: z.object({
          approvalId: z.string(),
          run: z.string(),
          environment: z.string(),
          about: z.string().nullable()
        }),
        place: z.object({ symbol: z.string() }),
        completions: count
      })
    })
  ),
  omitted: z.object({ findings: count })
})
type DriftAnswer = z.infer<typeof driftAnswer>

const standingAnswer = z.object({
  status: z.literal('ok'),
  approvals: z.array(z.object({ approvalId: z.string(), state: z.string() }))
})

/** What recorded runs add to a review. The IDs stay on this host. */
export type ObservedRuns = {
  results: ObservedRunResults
  /** Every approval that must still stand before anything of this may be shown. */
  approvalIds: readonly string[]
}

type Shown = { finding: ObservedRunResults['findings'][number]; approvalId: string }

const linesOf = (results: Omit<ObservedRunResults, 'text'>) =>
  observedRunLines(results, ENGLISH_REQUIREMENT_WORDS)

/** A run of any other version than these two says nothing about what changed between them. */
function shownFindings({ findings }: DriftAnswer): Shown[] {
  return findings.flatMap(({ scenarioId, expected, observed: { run, place, completions } }) =>
    run.about === 'this_index' || run.about === 'before'
      ? [
          {
            approvalId: run.approvalId,
            finding: {
              scenarioId: shortened(scenarioId, MAX.name),
              title: shortened(expected.title, MAX.name),
              symbol: shortened(place.symbol, MAX.name),
              run: shortened(run.run, MAX.name),
              environment: shortened(run.environment, MAX.name),
              side: run.about === 'before' ? 'before' : 'after',
              completions
            }
          }
        ]
      : []
  )
}

/** Runs that nobody could compare, because their version isn't indexed here. */
function notCompared({ scenarios }: DriftAnswer): { approvalIds: string[]; commit?: string } {
  const builds = new Map(
    scenarios.flatMap(({ runs }) => runs).map(({ approvalId, build }) => [approvalId, build])
  )
  const approvalIds = [
    ...new Set(
      scenarios
        .flatMap(({ insufficient }) => insufficient)
        .flatMap(({ reason, approvalId }) =>
          reason === 'build_not_indexed' && approvalId !== undefined ? [approvalId] : []
        )
    )
  ]
  const [commit, ...others] = new Set(
    approvalIds.map((id) => {
      const build = builds.get(id)
      return build?.kind === 'commit' ? build.digest.slice(0, COMMIT_LETTERS) : null
    })
  )
  return { approvalIds, ...(commit && others.length === 0 ? { commit } : {}) }
}

function observedIn(answer: DriftAnswer): ObservedRuns | null {
  const found = shownFindings(answer)
  const left = notCompared(answer)
  if (found.length + left.approvalIds.length === 0) {
    return null
  }
  // Two operations of one run can read the same, and one line is enough for both.
  const distinct = [...new Map(found.map((one) => [JSON.stringify(one.finding), one])).values()]
  const told = (shown: readonly Shown[]): ObservedRuns => {
    const results = {
      findings: shown.map(({ finding }) => finding),
      omitted: found.length - shown.length + answer.omitted.findings,
      notCompared: left.approvalIds.length,
      ...(left.commit ? { missingCommit: left.commit } : {})
    }
    const text = linesOf(results).join('\n')
    return text.length > MAX.text && shown.length > 0
      ? told(shown.slice(0, -1))
      : {
          results: { ...results, text },
          approvalIds: [
            ...new Set([...found.map(({ approvalId }) => approvalId), ...left.approvalIds])
          ]
        }
  }
  return told(distinct.slice(0, MAX.findings))
}

/**
 * What runs of the two versions show about the approved scenarios, or null when there is nothing to
 * add. Only a lost grant is worth an error: nothing else may cost a reader the verdicts beside it.
 */
export async function readObservedRuns(
  ask: AskAnalyzer,
  { workspaceId }: BehaviorComparison,
  { before, after }: BehaviorReview
): Promise<ObservedRuns | null> {
  const read = ask('find_behavior_drift', {
    workspaceId,
    generationId: after.generation,
    before: { generationId: before.generation },
    runsOnly: true
  }).then(
    (raw) => ({ raw }),
    (error: unknown) => ({ error })
  )
  const answer = await withTimeout(read, READ_MS, { raw: null })
  if ('error' in answer) {
    if (saysWhy(answer.error, 'scope_denied')) {
      throw answer.error
    }
    return null
  }
  // One result serves every reader, and a phone may not learn where the host keeps its files.
  const found = driftAnswer.safeParse(forPairedDevice(answer.raw))
  return found.success ? observedIn(found.data) : null
}

/** Whether every run behind a result may still be read. Null when nobody could say. */
export async function areStillReadable(
  ask: AskAnalyzer,
  { approvalIds }: ObservedRuns
): Promise<boolean | null> {
  const answer = standingAnswer.safeParse(
    await withTimeout(ask('observation_status', {}), STANDING_MS, null)
  )
  if (!answer.success) {
    return null
  }
  const readable = new Set(
    answer.data.approvals
      .filter(({ state }) => state === 'active' || state === 'stopped')
      .map(({ approvalId }) => approvalId)
  )
  return approvalIds.every((id) => readable.has(id))
}
