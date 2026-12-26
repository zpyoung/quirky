import type { z } from 'zod'
import {
  CHECK_CORRECTION_CONTRACT,
  CHECK_PLAN_CONTRACT,
  RUN_SUMMARY_CONTRACT
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { ChatContext } from '../../native-chat/chat-context/chat-context'
import type { ChatOwnership } from '../../native-chat/change-ownership/chat-ownership'
import type { ChatDelegation } from '../../native-chat/delegation/chat-delegation'
import type { TraceRecorder } from '../../trajectory-capture/trace-recorder'
import { worktreeWorkspaceKey } from '../../../shared/workspace-scope'
import { changeImpactModule } from './change-impact-module'
import type { HarnessCapabilitySources, HarnessChat } from './chat-capabilities'
import { ChatLanguageTools } from './chat-language-tools'
import { delegationModule } from './delegation-module'
import { editVersionsModule } from './edit-versions-module'
import { EditedFileReads } from './edited-file-read'
import {
  defineHostModule,
  hostEvent,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'
import { languageToolsModule } from './language-tools-module'
import { pinnedContextModule } from './pinned-context-module'
import { present } from './present-module'
import type { HarnessBridgeRecords } from './harness-bridge-records'
import type { HarnessExtensionPlan } from './harness-extension-plan'
import { shorterOutputModule } from './shorter-output-module'
import { ownershipModule } from './ownership-module'
import { projectKnowledge } from './project-knowledge-module'
import { toolSelection } from './tool-selection-host'
import { trajectoryModule } from './trajectory-module'
import { trajectoryHistoryModule, type TrajectoryHostDeps } from './trajectory-history-module'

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
    decide: hostRequest(correction.requests.decide, async ({ calls }, call) => {
      const { checks, runBoundary, signal } = call
      const boundary = checks && (await runBoundary?.())
      if (!checks || !boundary || boundary.turnId === null) {
        const [remaining, operationId] = [0, null]
        return { action: 'finish' as const, reason: 'unavailable', remaining, operationId }
      }
      return checks.decideCorrection({ source: 'run-end', calls, signal, ...boundary })
    })
  },
  events: {
    progress: hostEvent(correction.events.progress, ({ operationId, state }, { checks }) =>
      checks?.settleCorrection(operationId, state)
    )
  }
})

/** Every module of one chat, in the order of `HARNESS_MODULE_CONTRACTS`. */
export function hostHarnessModules(
  trace: TraceRecorder,
  chatContext: ChatContext,
  records: HarnessBridgeRecords,
  qualifies: HarnessExtensionPlan['qualifies'],
  {
    languages,
    impact,
    agentManifest
  }: Pick<HarnessCapabilitySources, 'languages' | 'impact' | 'agentManifest'>,
  chat: HarnessChat & {
    folder: string
    delegation: () => ChatDelegation | null
    ownership: () => ChatOwnership | null
  },
  trajectory?: TrajectoryHostDeps
): readonly HostHarnessModule[] {
  const { workspace, workspaceKind } = chat
  const workspaceId = workspaceKind === 'folder' ? workspace : worktreeWorkspaceKey(workspace)
  const reads = new EditedFileReads()
  // Shared, so what a file held before an edit is kept once, whichever module saw the edit.
  const tools = languages ? new ChatLanguageTools(languages, workspaceId, reads) : null
  return [
    runSummary,
    checkPlan,
    checkCorrection,
    shorterOutputModule(records.keptOutputs, qualifies),
    pinnedContextModule(chatContext, (call) =>
      agentManifest
        ? agentManifest({
            host: call.scope.host,
            workspace: call.scope.workspace,
            workspaceKind,
            session: call.scope.session
          })
        : Promise.resolve({ status: 'unavailable' as const })
    ),
    trajectoryModule(trace),
    ...(trajectory ? [trajectoryHistoryModule(trajectory)] : []),
    toolSelection,
    present,
    languageToolsModule(tools),
    editVersionsModule(records.editVersions, chat, reads),
    changeImpactModule(impact ?? null, chat, workspaceId, tools),
    delegationModule(chat.delegation),
    ownershipModule(chat.ownership),
    projectKnowledge
  ]
}
