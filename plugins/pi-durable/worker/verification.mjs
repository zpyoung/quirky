import {
  defineDoc,
  defineExtension,
  defineSignal,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  LiveDoc
} from '@earendil-works/pi-durable'
import { obj, str } from '@earendil-works/pi-schema'

/** Corrections asked for, per request, so duplicate wakes and restarts ask at most once. */
export const VerificationBudget = defineDoc({
  kind: 'quirky.verification-budget',
  version: 1,
  scope: 'session',
  initial: () => ({ byRequest: {} }),
  checkpointWhen: () => false
})

/** The host's signal that fresh evidence landed; wakes the parked verification at once. */
export const VerificationReady = defineSignal({
  name: 'quirky.verification-ready',
  version: 1,
  schema: obj({ requestKey: str() })
})

const PENDING_BUDGET_MS = 30 * 60_000

const terminal = (result) => ({
  status: 'terminal',
  outcome: { status: 'completed', result }
})

/**
 * Holds a proposed answer for the host's verdict on the current files. Pending evidence parks
 * the task asleep on the host's verification signal (or the wait deadline, whichever comes
 * first); the answer does not stand and no new turn starts until the host can judge or the
 * wait budget runs out. There is no timer re-ask: each wake is a host signal or the deadline.
 * A failed verdict the host reserved one correction for sends the agent back once per request;
 * every other outcome lets the answer stand, unverified where the host could not verify it.
 * The host runs the checks and owns their evidence; this task only spends the one continuation
 * the host reserved.
 */
export function createVerificationExtension({ hostTools }) {
  const verifyAnswer = defineTask({
    name: 'quirky.verify-answer',
    version: 1,
    initial: (input) => ({ phase: 'ask', requestKey: input.requestKey, waitedMs: 0 }),
    phases: {
      ask: async (task, runtime, context) => {
        const checkpoint = task.state.checkpoint
        const budget = await runtime.snapshot(VerificationBudget, context)
        const spent = budget?.byRequest?.[checkpoint.requestKey]?.corrections ?? 0
        const verdict = (
          await hostTools.call('verify', {
            requestKey: checkpoint.requestKey,
            correctionsSpent: spent
          })
        ).result ?? {
          status: 'unavailable',
          failures: [],
          correctionsLeft: null,
          correctionAllowed: false
        }
        const now = runtime.now()
        const waitedMs = Math.min(
          PENDING_BUDGET_MS,
          (checkpoint.waitedMs ?? 0) + (checkpoint.parkedAt ? now - checkpoint.parkedAt : 0)
        )
        const deadline = checkpoint.deadline ?? now + (PENDING_BUDGET_MS - waitedMs)
        if (verdict.status === 'pending' && waitedMs < PENDING_BUDGET_MS) {
          await runtime.commit(
            async () => ({
              status: 'sleeping',
              checkpoint: {
                phase: 'ask',
                requestKey: checkpoint.requestKey,
                waitedMs,
                deadline,
                parkedAt: now
              },
              until: deadline,
              signals: [VerificationReady.key(checkpoint.requestKey)]
            }),
            context
          )
          return
        }
        const failures = verdict.failures ?? []
        // Only an explicit host reservation authorizes another turn; unknown budget never does.
        const mayCorrect =
          verdict.status === 'failed' &&
          failures.length > 0 &&
          spent === 0 &&
          verdict.correctionAllowed === true
        const titles = failures.map((failure) => failure.title).join(', ')
        const result = mayCorrect
          ? {
              continue: `Host checks failed on the current files: ${titles}. Fix them, then answer again. Do not claim success without current evidence.`
            }
          : {}
        await runtime.commit(async (tx) => {
          const doc = await tx.doc(VerificationBudget)
          const entry = (doc.byRequest[checkpoint.requestKey] ??= { corrections: 0 })
          if (mayCorrect) {
            entry.corrections += 1
          }
          entry.lastStatus = verdict.status
          return terminal(result)
        }, context)
      }
    },
    abort: (_task, runtime, context) => runtime.commit(() => terminal({}), context)
  })

  return defineExtension({
    name: 'host-verification',
    tasks: [verifyAnswer],
    hooks: [
      hook(GenerationTask, {
        onYield: async (_answer, api, context) => {
          // A host that never declared scoped tools gets no verification exchange at all.
          if (!hostTools.available) {
            return undefined
          }
          const live = await api.snapshot(LiveDoc, api.conversationId, context)
          const inputs = (live?.run?.inputs ?? []).join(':')
          const requestKey = inputs || `yield:${live?.run?.yield?.answer ?? 'unknown'}`
          return { kind: 'tasks', tasks: [hookTask(verifyAnswer, { requestKey })] }
        }
      })
    ]
  })
}
