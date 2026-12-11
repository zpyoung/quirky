import { useCallback, useMemo } from 'react'
import { View } from 'react-native'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import type { NativeChatTaskListPredecessors } from '../../../src/shared/native-chat-task-list-history'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { isActionableStructuredAgentSessionPrompt } from '../../../src/shared/structured-agent-session-live-turn'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'
import type { AgentJournalMentionItem } from '../../../src/shared/agent-session-mention-item'
import type { MobileConsultRow } from './mobile-native-chat-consult-items'
import { MobileBrainstormStepCard } from './brainstorm/MobileBrainstormStepCard'
import type { MobileBrainstorm } from './brainstorm/use-mobile-brainstorm'
import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import { mobileNativeChatRowId } from './MobileNativeChatScrollHold'
import { mobileNativeChatUnsentNotices } from './mobile-native-chat-unsent-notices'
import type { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import type { MobileNativeChatRunAsideRows } from './mobile-native-chat-tool-run-props'

const NO_SKILL_USES: ReadonlyMap<string, AgentJournalSkillUseItem> = new Map()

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
  brainstorm,
  skillUses,
  mentions,
  consultRows,
  unreadItemId = null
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
  /** The chat's brainstorm, whose steps draw as cards by row id and never fold with their turn. */
  brainstorm?: MobileBrainstorm
  /** The `skill-use` journal rows, by row id; each draws as the Used skill row. */
  skillUses?: ReadonlyMap<string, AgentJournalSkillUseItem>
  /** The `mention` journal rows, by row id; each draws as a ping or a reply to one. */
  mentions?: ReadonlyMap<string, AgentJournalMentionItem>
  /** The consult rows, by row id; each draws as its peer card, round marker or Open marker. */
  consultRows?: ReadonlyMap<string, MobileConsultRow>
  /** The reply the unread line sits above for this visit. */
  unreadItemId?: string | null
}): ({ item, index }: { item: NativeChatMessage; index: number }) => React.JSX.Element {
  const unsentNotices = useMemo(
    () => mobileNativeChatUnsentNotices(turnJournal, agent),
    [turnJournal, agent]
  )
  const runAsideRows = useMemo<MobileNativeChatRunAsideRows>(
    () => ({ skillUses: skillUses ?? NO_SKILL_USES, receipts: receipts ?? null }),
    [receipts, skillUses]
  )
  return useCallback(
    ({ item, index }) => {
      const step = brainstorm?.snapshot.steps.get(item.id)
      if (brainstorm && step) {
        return (
          <View testID={mobileNativeChatRowId(rowKeyOf(item))}>
            <MobileBrainstormStepCard
              entry={step}
              actions={brainstorm.actions}
              workspaceKind={brainstorm.snapshot.state?.workspaceKind}
            />
          </View>
        )
      }
      const turnRow = turns.resolveRow(index, item)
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
          unsentNotice={item.unsent ? unsentNotices.get(item.id) : undefined}
          receipt={receipts?.get(item.id)}
          awaiting={isActionableStructuredAgentSessionPrompt(item.id, actionablePromptIds)}
          skillUse={skillUses?.get(item.id)}
          mention={mentions?.get(item.id)}
          consultRow={consultRows?.get(item.id)}
          {...turnRow}
          runOwner={runOwners.get(item.id)}
          runAsideRows={turnRow.workRun ? runAsideRows : undefined}
          unreadAbove={item.id === unreadItemId}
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
      brainstorm,
      skillUses,
      mentions,
      consultRows,
      runAsideRows,
      unreadItemId
    ]
  )
}
