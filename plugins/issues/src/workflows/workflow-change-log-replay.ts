import { z } from 'zod'
import { ISSUE_KINDS, ISSUE_PRIORITIES, ISSUE_STATUSES } from '../issue-types'
import type { IssueMatchFacts } from './workflow-run-types'
import { readNumber, readText, readTextOrNull } from '../issues-row-mapping'
import { readWorkflow, toLive, type LiveWorkflow } from './workflow-definitions'
import { matchChange, type DetectionDeps } from './workflow-detection'
import { SYSTEM_ORIGIN, errorText, writeTx, type EngineContext } from './workflow-engine-context'
import { parseStored } from './workflow-row-schemas'

const MAX_REPLAY_FAILURES = 5

const MatchFactsSchema = z.object({
  uid: z.string(),
  projectKey: z.string(),
  kind: z.enum(ISSUE_KINDS),
  priority: z.enum(ISSUE_PRIORITIES),
  status: z.enum(ISSUE_STATUSES),
  labels: z.array(z.string()),
  filedBy: z.enum(['human', 'agent']),
  locationPath: z.string().nullable(),
  lastExternalTouchAt: z.number(),
  statusChangedAt: z.number(),
  automationDepth: z.number(),
  workedByKind: z.enum(['human', 'agent', 'unknown-agent']).nullable()
})

const OriginSchema = z.object({ kind: z.enum(['direct', 'workflow']) })

const EffectiveSchema = z.array(
  z.object({ workflowUid: z.string(), rev: z.number(), position: z.number() })
)

function effectiveWorkflows(
  ctx: EngineContext,
  effective: z.infer<typeof EffectiveSchema>
): LiveWorkflow[] {
  const db = ctx.store.connection()
  return [...effective]
    .sort((a, b) => a.position - b.position)
    .flatMap((entry) => {
      const workflow = readWorkflow(db, entry.workflowUid)
      return workflow ? [toLive(db, workflow, entry.rev)] : []
    })
}

/**
 * Replays changes whose detection could not run inline, in `id` order, one row per
 * transaction. Each row is evaluated against the revisions that were live when it was logged
 * and deleted in the same transaction as the runs it creates. A row that throws stays and
 * blocks later rows for the same issue only. Returns the number of rows replayed.
 */
export function replayChangeLog(
  ctx: EngineContext,
  deps: DetectionDeps,
  failures: Map<number, number>
): number {
  const rows = ctx.store
    .connection()
    .prepare(
      'SELECT * FROM workflow_change_log WHERE id>(SELECT processed FROM event_cursor) AND project_key IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 256'
    )
    .all(JSON.stringify(ctx.service.approvedKeys()))
  const blocked = new Set<string>()
  let replayed = 0
  for (const row of rows) {
    const id = readNumber(row, 'id')
    const issueUid = readText(row, 'issue_uid')
    if (blocked.has(issueUid)) {
      continue
    }
    try {
      writeTx(ctx, SYSTEM_ORIGIN, (scope) => {
        if (
          !scope.db
            .prepare(
              'SELECT 1 FROM workflow_change_log WHERE id=? AND id>(SELECT processed FROM event_cursor)'
            )
            .get(id)
        ) {
          return
        }
        const after: IssueMatchFacts = MatchFactsSchema.parse(
          JSON.parse(readText(row, 'after_json'))
        )
        after.projectKey = readText(row, 'project_key')
        const before = parseStored(MatchFactsSchema, readTextOrNull(row, 'before_json'))
        const origin = OriginSchema.parse(JSON.parse(readText(row, 'origin_json')))
        const effective = EffectiveSchema.parse(JSON.parse(readText(row, 'effective_json')))
        const engineChangeToExisting = origin.kind === 'workflow' && before !== null
        if (!engineChangeToExisting) {
          matchChange(
            scope,
            { uid: issueUid, before, after },
            effectiveWorkflows(ctx, effective),
            deps,
            readNumber(row, 'at')
          )
        }
        scope.db.prepare('DELETE FROM workflow_change_log WHERE id = ?').run(id)
        scope.touch(after.projectKey)
      })
      failures.delete(id)
      replayed += 1
    } catch (error) {
      blocked.add(issueUid)
      const count = (failures.get(id) ?? 0) + 1
      failures.set(id, count)
      ctx.log(`change log row ${id} failed to replay`, error)
      if (count === MAX_REPLAY_FAILURES) {
        ctx.store.write(ctx.now(), (scope) =>
          ctx
            .ports()
            ?.attention(scope)
            .notify({
              title: 'An issue change could not be checked against workflows',
              body: `Replay of change ${id} failed ${count} times: ${errorText(error)}`,
              to: ['desktop'],
              attentionKey: `change-log:${id}`
            })
        )
      }
    }
  }
  return replayed
}
