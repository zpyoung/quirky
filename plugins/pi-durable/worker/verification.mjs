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

const terminal = (result) => ({
  status: 'terminal',
  outcome: { status: 'completed', result }
})

/**
 * Holds a proposed answer for the host's verdict on the current files. A failed verdict and a
 * correction still allowed send the agent back once per request; every other outcome lets the
 * answer stand, unverified where the host could not verify it. The host runs the checks and
 * owns their evidence; this task only spends the one continuation.
 */
export function createVerificationExtension({ hostTools }) {
  const verifyAnswer = defineTask({
    name: 'quirky.verify-answer',
    version: 1,
    initial: (input) => ({ phase: 'ask', requestKey: input.requestKey }),
    phases: {
      ask: async (task, runtime, context) => {
        const verdict = (await hostTools.call('verify', { requestKey: task.state.requestKey }))
          .result ?? {
          status: 'unavailable',
          failures: [],
          correctionsLeft: null,
          correctionAllowed: false
        }
        const budget = await runtime.snapshot(VerificationBudget, context)
        const spent = budget?.byRequest?.[task.state.requestKey]?.corrections ?? 0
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
          const live = await api.snapshot(LiveDoc, api.conversationId, context)
          const inputs = (live?.run?.inputs ?? []).join(':')
          const requestKey = inputs || `yield:${live?.run?.yield?.answer ?? 'unknown'}`
          return { kind: 'tasks', tasks: [hookTask(verifyAnswer, { requestKey })] }
        }
      })
    ]
  })
}
