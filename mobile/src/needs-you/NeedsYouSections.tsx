import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { Inbox } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { NeedsYouFloorDetail } from './NeedsYouFloorDetail'
import { NeedsYouHostBanner } from './NeedsYouHostBanner'
import { NeedsYouOlderAskRow } from './NeedsYouOlderAskRow'
import { NeedsYouRow } from './NeedsYouRow'
import { NeedsYouUpdateRow } from './NeedsYouUpdateRow'
import { NeedsYouWorkflowApprovals } from './NeedsYouWorkflowApprovals'
import type { NeedsYouSourceTarget } from './needs-you-source-target'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouController } from './use-needs-you'

/**
 * The Needs you list: Workflow approvals, Waiting on you (oldest first), Avatar is looking at (held, not counted) and
 * Updates (Done, Clear all), with a banner per host the list cannot fully show. The Needs you tab
 * and the avatar screen render this same component. `focusItemId` marks an item a push named and
 * asks the owner of the scroll view to bring it into sight.
 */
export function NeedsYouSections({
  controller,
  variant,
  focusItemId = null,
  focusHostId = null,
  onOpenSource,
  onAnswerFocusChange,
  onScrollToY
}: {
  controller: NeedsYouController
  /** `embedded` draws nothing while there is nothing to show; `tab` always says so. */
  variant: 'tab' | 'embedded'
  focusItemId?: string | null
  focusHostId?: string | null
  onOpenSource: (target: NeedsYouSourceTarget) => void
  onAnswerFocusChange?: (focused: boolean) => void
  onScrollToY?: (y: number) => void
}) {
  const { view, now } = controller
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const [clearError, setClearError] = useState<string | null>(null)
  const positions = useRef(new Map<string, number>())
  const scrolledFor = useRef<string | null>(null)
  const focusKey =
    focusItemId === null
      ? null
      : ([...view.workflowApprovals, ...view.waiting, ...view.held, ...view.updates].find(
          (row) =>
            (focusHostId === null || row.hostId === focusHostId) &&
            (row.kind === 'item' ? row.item.id : row.ask.askId) === focusItemId
        )?.key ?? null)

  const scrollToFocus = (itemId: string, y: number): void => {
    if (scrolledFor.current !== itemId) {
      scrolledFor.current = itemId
      onScrollToY?.(y)
    }
  }
  const reportLayout = (key: string, y: number): void => {
    positions.current.set(key, y)
    if (key === focusKey) {
      scrollToFocus(key, y)
    }
  }
  useEffect(() => {
    const y = focusKey === null ? undefined : positions.current.get(focusKey)
    if (focusKey !== null && y !== undefined) {
      scrollToFocus(focusKey, y)
    }
  }, [focusKey])

  const detailRow =
    detailKey === null
      ? undefined
      : [...view.waiting, ...view.held].find(
          (row) => row.kind === 'item' && !row.ended && row.key === detailKey
        )
  if (detailRow?.kind === 'item') {
    return (
      <NeedsYouFloorDetail
        row={detailRow}
        showHost={view.multiHost}
        onAnswer={controller.answer}
        onBack={() => setDetailKey(null)}
        onOpenSource={onOpenSource}
        onAnswerFocusChange={onAnswerFocusChange}
      />
    )
  }

  const nothingToShow =
    view.workflowApprovals.length === 0 &&
    view.waiting.length === 0 &&
    view.held.length === 0 &&
    view.updates.length === 0
  if (nothingToShow && variant === 'embedded' && view.banners.length === 0) {
    return null
  }

  const clear = async (
    target: Parameters<NeedsYouController['clearUpdates']>[0]
  ): Promise<void> => {
    setClearError(await controller.clearUpdates(target))
  }

  return (
    <View style={styles.content} testID="needs-you-sections">
      {view.banners.map((banner) => (
        <NeedsYouHostBanner key={`${banner.hostId}:${banner.tone}`} banner={banner} />
      ))}
      {nothingToShow && variant === 'tab' ? (
        view.loading ? (
          <View style={styles.empty}>
            <ActivityIndicator size="small" color={colors.textSecondary} />
          </View>
        ) : (
          <View style={styles.empty}>
            <Inbox size={28} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>Nothing needs you</Text>
            <Text style={styles.emptyText}>
              You'll get a notification when something waits on you.
            </Text>
          </View>
        )
      ) : null}
      <NeedsYouWorkflowApprovals
        rows={view.workflowApprovals}
        now={now}
        showHost={view.multiHost}
        focusKey={focusKey}
        onAnswer={controller.answer}
        onLayoutY={reportLayout}
      />
      {view.waiting.length > 0 ? (
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Waiting on you</Text>
          <Text style={styles.sectionCount}>{view.count - view.workflowApprovals.length}</Text>
        </View>
      ) : null}
      {view.waiting.map((row) =>
        row.kind === 'older-ask' ? (
          <NeedsYouOlderAskRow
            key={row.key}
            row={row}
            now={now}
            showHost={view.multiHost}
            onAnswer={controller.answerOlderAsk}
            onOpenSource={onOpenSource}
            onLayoutY={(y) => reportLayout(row.key, y)}
          />
        ) : (
          <NeedsYouRow
            key={row.key}
            row={row}
            now={now}
            showHost={view.multiHost}
            focused={row.key === focusKey}
            onAnswer={controller.answer}
            onCancel={controller.cancel}
            onReview={(reviewed) => setDetailKey(reviewed.key)}
            onOpenSource={onOpenSource}
            onLayoutY={(y) => reportLayout(row.key, y)}
            onAnswerFocusChange={onAnswerFocusChange}
          />
        )
      )}
      {view.held.length > 0 ? (
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Avatar is looking at</Text>
          <Text style={styles.sectionCount}>{view.held.length}</Text>
        </View>
      ) : null}
      {view.held.map((row) => (
        <NeedsYouRow
          key={row.key}
          row={row}
          now={now}
          showHost={view.multiHost}
          focused={row.key === focusKey}
          held
          onAnswer={controller.answer}
          onCancel={controller.cancel}
          onReview={(reviewed) => setDetailKey(reviewed.key)}
          onOpenSource={onOpenSource}
          onLayoutY={(y) => reportLayout(row.key, y)}
          onAnswerFocusChange={onAnswerFocusChange}
        />
      ))}
      {view.updates.length > 0 ? (
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Updates</Text>
          <Text style={styles.sectionCount}>{view.updates.length}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear all"
            style={styles.textButton}
            onPress={() => void clear('all')}
          >
            <Text style={styles.textButtonLabel}>Clear all</Text>
          </Pressable>
        </View>
      ) : null}
      {clearError !== null ? (
        <Text style={[styles.error, styles.sectionHeader]}>{clearError}</Text>
      ) : null}
      {view.updates.map((row) => (
        <NeedsYouUpdateRow
          key={row.key}
          row={row}
          now={now}
          showHost={view.multiHost}
          focused={row.key === focusKey}
          onDone={(done) => void clear(done)}
          onOpenSource={onOpenSource}
          onLayoutY={(y) => reportLayout(row.key, y)}
        />
      ))}
    </View>
  )
}
