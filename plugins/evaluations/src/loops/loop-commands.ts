import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { answer, isEvaluator, type WithProjectDb } from '../dataset/dataset-commands'
import { DatasetProblem } from '../dataset/case-store'
import { ownerActor } from '../evidence/owner-actor'
import { issueNamed } from '../outcomes/outcome-commands'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { judgeLoops } from './loop-outcomes'
import { countLoops, describeLoop, describeLoops } from './loop-report'
import { StoredLoops } from './loop-store'
import { syncLoops } from './loop-sync'

const PANEL_BUDGET_MS = 10_000

const projectKey = z.string().min(1)
const loopId = z.string().min(1).max(128)

const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey,
    view: z.literal('list'),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({ projectKey, view: z.literal('loop'), loopId })
])
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('read-now') }),
  z.strictObject({
    projectKey,
    action: z.literal('link'),
    loopId,
    /** The issue's key or ID. Null takes the link back. */
    issue: z.string().trim().min(1).max(256).nullable(),
    note: z.string().trim().min(1).max(500)
  })
])

export async function readLoops(context: Context, rawInput: unknown, withProjectDb: WithProjectDb) {
  const input = readInput.parse(rawInput)
  return withProjectDb(input.projectKey, (db) =>
    answer<object>(async () => {
      const loops = new StoredLoops(db, input.projectKey)
      const judged = judgeLoops(db, input.projectKey, loops, Date.now())
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        return countLoops(judged, loops.sync())
      }
      const hasRule = new OutcomeLedger(db, input.projectKey).rules().length > 0
      if (input.view === 'list') {
        const isObserving = loops.isObserving()
        return describeLoops(judged, { sync: loops.sync(), isObserving, hasRule }, input.offset)
      }
      const loop = judged.find((item) => item.loopId === input.loopId)
      if (!loop) {
        throw new DatasetProblem('loop_unknown')
      }
      return describeLoop(loop, { hasRule })
    })
  )
}

export async function changeLoops(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  if (input.action === 'read-now') {
    return withProjectDb(input.projectKey, async (db) => {
      await syncLoops({
        loops: new StoredLoops(db, input.projectKey),
        history: context.loopHistory,
        projectKey: input.projectKey,
        now: Date.now,
        deadline: Date.now() + PANEL_BUDGET_MS,
        isAsked: true
      })
      return { ok: true }
    })
  }
  const person = ownerActor(context)
  return withProjectDb(input.projectKey, (db) =>
    answer<object>(async () => {
      const at = Date.now()
      const loops = new StoredLoops(db, input.projectKey)
      db.transaction(() => {
        if (!loops.get(input.loopId)) {
          throw new DatasetProblem('loop_unknown')
        }
        const named =
          input.issue === null
            ? { issueKey: null }
            : issueNamed(new OutcomeLedger(db, input.projectKey), input.issue, at)
        if ('problem' in named) {
          throw new DatasetProblem(named.problem, named.detail)
        }
        loops.link(input.loopId, { ...named, by: person.id, at, note: input.note })
      })
      return { ok: true }
    })
  )
}
