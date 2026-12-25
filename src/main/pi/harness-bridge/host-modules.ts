import type { z } from 'zod'
import {
  CHECK_CORRECTION_CONTRACT,
  CHECK_PLAN_CONTRACT,
  RUN_SUMMARY_CONTRACT
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { ChatContext } from '../../native-chat/chat-context/chat-context'
import type { TraceRecorder } from '../../trajectory-capture/trace-recorder'
import {
  defineHostModule,
  hostEvent,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'
import { pinnedContextModule } from './pinned-context-module'
import { present } from './present-module'
import { toolSelection } from './tool-selection-host'
import { trajectoryModule } from './trajectory-module'

const { requests, events, commands } = RUN_SUMMARY_CONTRACT

/** The chat's totals across restarts, which only the host remembers. */
function chatTotals(call: HostModuleCall): z.infer<typeof requests.totals.result> {
  const runs = call.reported('run-finished', events['run-finished'])
  return runs.reduce(
    (totals, run) => ({
      runs: totals.runs + 1,
      toolCalls: totals.toolCalls + run.toolCalls,
      toolFailures: totals.toolFailures + run.toolFailures
    }),
    { runs: 0, toolCalls: 0, toolFailures: 0 }
  )
}

export const runSummary = defineHostModule(RUN_SUMMARY_CONTRACT, {
  requests: { totals: hostRequest(requests.totals, (_params, call) => chatTotals(call)) },
  events: {
    'run-finished': hostEvent(events['run-finished'], (_run, call) =>
      call.command('show-totals', commands['show-totals'], chatTotals(call))
    )
  }
})

const checkPlan = defineHostModule(CHECK_PLAN_CONTRACT, {
  requests: {
    checklist: hostRequest(CHECK_PLAN_CONTRACT.requests.checklist, async (_params, { checks }) => ({
      checklist: (await checks?.checklist()) ?? null
    })),
    'check-evidence': hostRequest(
      CHECK_PLAN_CONTRACT.requests['check-evidence'],
      async ({ checkId }, { checks }) => ({ evidence: (await checks?.evidence(checkId)) ?? null })
    )
  },
  events: {
    'tests-linked': hostEvent(CHECK_PLAN_CONTRACT.events['tests-linked'], ({ paths }, call) => {
      void call.checks?.linkTests(CHECK_PLAN_CONTRACT.id, paths)
    })
  }
})

const correction = CHECK_CORRECTION_CONTRACT

const checkCorrection = defineHostModule(correction, {
  requests: {
    decide: hostRequest(correction.requests.decide, async ({ costMicros }, call) => {
      const { checks, runBoundary, turnId, signal } = call
      if (!checks || !runBoundary || turnId === null) {
        const [remaining, operationId] = [0, null]
        return { action: 'finish' as const, reason: 'unavailable', remaining, operationId }
      }
      const boundary = await runBoundary()
      return checks.decideCorrection({
        source: 'run-end',
        turnId,
        costMicros,
        signal,
        ...boundary
      })
    })
  },
  events: {
    started: hostEvent(correction.events.started, ({ operationId }, { checks }) =>
      checks?.settleCorrection(operationId, 'started')
    ),
    withdrawn: hostEvent(correction.events.withdrawn, ({ operationId }, { checks }) =>
      checks?.settleCorrection(operationId, 'withdrawn')
    )
  }
})

/** Every module of one chat, in the order of `HARNESS_MODULE_CONTRACTS`. */
export const hostHarnessModules = (
  trace: TraceRecorder,
  chatContext: ChatContext
): readonly HostHarnessModule[] => [
  runSummary,
  checkPlan,
  checkCorrection,
  trajectoryModule(trace),
  pinnedContextModule(chatContext),
  toolSelection,
  present
]
