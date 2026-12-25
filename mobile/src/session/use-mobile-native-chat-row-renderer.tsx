import { useCallback, useMemo } from 'react'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import type { NativeChatTaskListPredecessors } from '../../../src/shared/native-chat-task-list-history'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { isActionableStructuredAgentSessionPrompt } from '../../../src/shared/structured-agent-session-live-turn'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'
import type { AgentJournalMentionItem } from '../../../src/shared/agent-session-mention-item'
import type { MobileConsultRow } from './mobile-native-chat-consult-items'
import type { VisualRenderItem } from '../../../src/shared/view-spec/visual-item-spec'
import type { MobileTurnChanges } from './mobile-native-chat-turn-changes'
import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import { mobileNativeChatUnsentNotices } from './mobile-native-chat-unsent-notices'
import type { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import { useMobileHostAgentsVersion, useMobileScreenAgentHostId } from './use-mobile-plugin-agent'

/** Desktop parity: `NativeChatTranscriptRow`'s context. */
export function useMobileNativeChatRowRenderer({
  rowKeyOf,
  runOwners,
  taskListPredecessors,
  fontScale,
  onOpenFile,
  structuredActivityUi,
  turns,
  turnJournal,
  agent,
  receipts,
  actionablePromptIds,
  skillUses,
  mentions,
  consultRows,
  decisions,
  turnChanges
}: {
  /** The row's place on the page, kept while older messages join it. */
  rowKeyOf: (message: NativeChatMessage) => string
  runOwners: ReadonlyMap<string, string>
  /** The last plan each task-list tool wrote before each row, by row id. */
  taskListPredecessors: ReadonlyMap<string, NativeChatTaskListPredecessors>
  fontScale: number
  onOpenFile?: (relativePath: string) => void
  structuredActivityUi: boolean
  turns: ReturnType<typeof useMobileNativeChatTurnDisclosure>
  turnJournal: NativeChatTurnJournal | null
  agent: string | null | undefined
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
  /** The `skill-use` journal rows, by row id; each draws as the Used skill row. */
  skillUses?: ReadonlyMap<string, AgentJournalSkillUseItem>
  /** The `mention` journal rows, by row id; each draws as a ping or a reply to one. */
  mentions?: ReadonlyMap<string, AgentJournalMentionItem>
  /** The consult rows, by row id; each draws as its peer card, round marker or Open marker. */
  consultRows?: ReadonlyMap<string, MobileConsultRow>
  /** The agent's decisions, by row id; each draws as the card that answers it. */
  decisions?: ReadonlyMap<string, VisualRenderItem>
  /** The reviewable turns' changes, by row id; each draws as its card. */
  turnChanges?: ReadonlyMap<string, MobileTurnChanges>
}): ({ item, index }: { item: NativeChatMessage; index: number }) => React.JSX.Element {
  const agentHostId = useMobileScreenAgentHostId()
  const hostAgentsVersion = useMobileHostAgentsVersion()
  const unsentNotices = useMemo(
    () => mobileNativeChatUnsentNotices(turnJournal, agent, agentHostId),
    [turnJournal, agent, agentHostId, hostAgentsVersion]
  )
  return useCallback(
    ({ item, index }) => {
      return (
        <MobileNativeChatMessage
          message={item}
          rowKey={rowKeyOf(item)}
          // The calls, not the record: a rebuilt record would defeat the row's memo.
          previousTodoWrite={taskListPredecessors.get(item.id)?.todowrite}
          previousUpdatePlan={taskListPredecessors.get(item.id)?.update_plan}
          fontScale={fontScale}
          onOpenFile={onOpenFile}
          structuredActivityUi={structuredActivityUi}
          onToggleTurn={turns.onToggleTurn}
          unsentNotice={item.unsent ? unsentNotices.get(item.id) : undefined}
          receipt={receipts?.get(item.id)}
          awaiting={isActionableStructuredAgentSessionPrompt(item.id, actionablePromptIds)}
          skillUse={skillUses?.get(item.id)}
          mention={mentions?.get(item.id)}
          consultRow={consultRows?.get(item.id)}
          decision={decisions?.get(item.id)}
          turnChanges={turnChanges?.get(item.id)}
          {...turns.resolveRow(index, item)}
          runOwner={runOwners.get(item.id)}
        />
      )
    },
    [
      rowKeyOf,
      runOwners,
      taskListPredecessors,
      fontScale,
      onOpenFile,
      structuredActivityUi,
      turns,
      unsentNotices,
      receipts,
      actionablePromptIds,
      skillUses,
      mentions,
      consultRows,
      decisions,
      turnChanges
    ]
  )
}
