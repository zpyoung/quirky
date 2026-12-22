import type { AppState } from '../store/types'
import { AGENT_STATUS_SYNC_UPDATED_AT_BUCKET_MS_FOR_TESTS } from './sync-runtime-graph/agent-status-projection'

type MainAgentStatus = AppState['agentStatusByPaneKey'][string]['mainAgent']

function mainAgentKey(mainAgent: MainAgentStatus) {
  return mainAgent ? [mainAgent.state, mainAgent.outcome ?? null, mainAgent.stateStartedAt] : null
}

/**
 * The pre-change whole-array serialization, verbatim apart from the pane-key order the caller picks.
 * The bucket width comes from the module under test so a drifted constant cannot make this
 * reference silently disagree for a reason unrelated to the change.
 */
export function referenceAgentStatusProjection(
  map: AppState['agentStatusByPaneKey'],
  comparePaneKeys: (a: string, b: string) => number
): string {
  return JSON.stringify(
    Object.entries(map)
      .sort(([a], [b]) => comparePaneKeys(a, b))
      .map(([paneKey, entry]) => ({
        paneKey,
        entryPaneKey: entry.paneKey,
        state: entry.state,
        workingMode: entry.workingMode ?? null,
        prompt: entry.prompt,
        updatedAtBucket: Math.floor(
          entry.updatedAt / AGENT_STATUS_SYNC_UPDATED_AT_BUCKET_MS_FOR_TESTS
        ),
        stateStartedAt: entry.stateStartedAt,
        // A new turn can keep the state (child work held it open); its stamp alone must republish.
        turnStartedAt: entry.turnStartedAt ?? null,
        turnEndedAt: entry.turnEndedAt ?? null,
        turnEndDisposition: entry.turnEndDisposition ?? null,
        agentType: entry.agentType ?? null,
        terminalTitle: entry.terminalTitle ?? null,
        stateHistory: entry.stateHistory.map((history) => ({
          state: history.state,
          prompt: history.prompt,
          startedAt: history.startedAt,
          interrupted: history.interrupted ?? null,
          mainAgent: mainAgentKey(history.mainAgent)
        })),
        toolName: entry.toolName ?? null,
        toolInput: entry.toolInput ?? null,
        interactivePrompt: entry.interactivePrompt ?? null,
        lastAssistantMessage: entry.lastAssistantMessage ?? null,
        lastAssistantMessageIsToolOutput: entry.lastAssistantMessageIsToolOutput ?? null,
        interrupted: entry.interrupted ?? null,
        mainAgent: mainAgentKey(entry.mainAgent),
        programStatus: entry.programStatus
          ? [
              entry.programStatus.state,
              entry.programStatus.kind ?? null,
              entry.programStatus.progress ?? null,
              entry.programStatus.message ?? null
            ]
          : null
      }))
  )
}
