import type { LoopObservation } from '../../shared/fork-loops/adaptive-observation'
import {
  LOOP_EVIDENCE_SCOPE,
  queueClaimKey
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { QUEUE_COLUMNS, toQueueItem, type LoopDatabase, type StoredLoop } from './loop-database'
import { readObservations } from './loop-objective-records'
import { hostCheckReports, type HostCheckReport } from './loop-rubric-artifacts'
import { parseWorkspaceInput } from './loop-workspace-input'

/** The workspace state and the iteration that made it; null before the first. */
export type JudgedVersion = { iteration: LoopObservation['iteration']; input: string }

type Connection = Pick<LoopDatabase, 'connection'>
type Scoped = { loop: StoredLoop; scope: string }

/** The Git tree of a state, or null where nothing kept one. */
export function treeOfInput(input: string): string | null {
  return parseWorkspaceInput(input).tree
}

/** What the work must achieve: the rubric's own text, else the prompt or queue items in scope. */
export function requirementsOf(
  { requirements }: Pick<LoopRubric, 'requirements'>,
  { loop, scope }: Scoped,
  database: Connection
): string {
  const { promptSource } = loop.config
  if (requirements !== undefined) {
    return requirements
  }
  if (promptSource.kind === 'repeat') {
    return promptSource.body
  }
  return database
    .connection()
    .prepare(`SELECT ${QUEUE_COLUMNS} FROM queue_items WHERE loop_id = ? ORDER BY position ASC`)
    .all(loop.id)
    .map(toQueueItem)
    .filter((item) => scope === LOOP_EVIDENCE_SCOPE || queueClaimKey(item) === scope)
    .map(({ body }) => body)
    .join('\n\n')
}

/** Every command the loop configures, with its last run on the version being judged. */
export function checkReports(
  { loop, scope }: Scoped,
  { iteration, input }: Pick<LoopObservation, 'iteration' | 'input'>,
  checks: readonly HostCheckReport[],
  database: Connection
): HostCheckReport[] {
  const { adaptive } = loop.config
  const signals = adaptive?.objective.kind === 'complete' ? adaptive.objective.signals : []
  const earlier = hostCheckReports(
    readObservations(database.connection(), loop.id).filter(
      (seen) =>
        seen.input === input &&
        seen.scope === scope &&
        seen.iteration?.n === iteration?.n &&
        seen.iteration?.attempt === iteration?.attempt &&
        seen.objectiveRevision >= (loop.objective?.since[seen.signalId] ?? Infinity)
    )
  )
  return [...signals, ...(adaptive?.constraints ?? [])].flatMap(({ id, probe }) =>
    probe.kind === 'command' || probe.kind === 'metric'
      ? [
          checks.find(({ signalId }) => signalId === id) ??
            earlier.findLast(({ signalId }) => signalId === id) ?? {
              signalId: id,
              value: null,
              outputTail: null
            }
        ]
      : []
  )
}
