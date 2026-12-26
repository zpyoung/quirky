import {
  defineDoc,
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  LiveDoc
} from '@earendil-works/pi-durable'

/** Corrections asked for, per request, so duplicate wakes and restarts ask at most once. */
export const VerificationBudget = defineDoc({
  kind: 'quirky.verification-budget',
  version: 1,
  scope: 'session',
  initial: () => ({ byRequest: {} }),
  checkpointWhen: () => false
})

const PENDING_POLL_MS = 30_000
const PENDING_BUDGET_MS = 30 * 60_000

const terminal = (result) => ({
  status: 'terminal',
  outcome: { status: 'completed', result }
})

/**
 * Holds a proposed answer for the host's verdict on the current files. Pending evidence parks
 * the task asleep (the answer does not stand and no new turn starts) until the host can judge
 * or the wait budget runs out. A failed verdict the host reserved one correction for sends the
 * agent back once per request; every other outcome lets the answer stand, unverified where the
 * host could not verify it. The host runs the checks and owns their evidence; this task only
 * spends the one continuation the host reserved.
 */
export function createVerificationExtension({ hostTools, pendingPollMs = PENDING_POLL_MS }) {
  const verifyAnswer = defineTask({
    name: 'quirky.verify-answer',
    version: 1,
    initial: (input) => ({ phase: 'ask', requestKey: input.requestKey, waitedMs: 0 }),
    phases: {
      ask: async (task, runtime, context) => {
        const budget = await runtime.snapshot(VerificationBudget, context)
        const spent = budget?.byRequest?.[task.state.requestKey]?.corrections ?? 0
        const verdict = (
          await hostTools.call('verify', {
            requestKey: task.state.requestKey,
            correctionsSpent: spent
          })
        ).result ?? {
          status: 'unavailable',
          failures: [],
          correctionsLeft: null,
          correctionAllowed: false
        }
        if (verdict.status === 'pending' && task.state.waitedMs < PENDING_BUDGET_MS) {
          await runtime.commit(
            () => ({
              status: 'sleeping',
              until: runtime.now() + pendingPollMs,
              checkpoint: {
                phase: 'ask',
                requestKey: task.state.requestKey,
                waitedMs: task.state.waitedMs + pendingPollMs
              }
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
          const entry = (doc.byRequest[task.state.requestKey] ??= { corrections: 0 })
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
