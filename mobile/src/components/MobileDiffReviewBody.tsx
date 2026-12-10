import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ActivityIndicator, FlatList, Image, Pressable, Text, View } from 'react-native'
import { RefreshCw } from 'lucide-react-native'
import type { DiffComment } from '../../../src/shared/diff-comment-types'
import type { PRCommentGroup } from '../../../src/shared/pr-comment-groups'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileDiffReviewLine } from './MobileDiffReviewLine'
import type {
  ReviewDiffLine,
  ReviewDiffState,
  ReviewScreenState
} from '../session/mobile-diff-review-screen-model'
import type { MobileDiffReviewQueueItem } from '../session/mobile-diff-review-queue'
import { mobileDiffReviewStyles as styles } from './mobile-diff-review-screen-styles'

type Props = {
  activeHunkIndex: number | null
  commentsByLine: ReadonlyMap<number, DiffComment[]>
  currentItem: MobileDiffReviewQueueItem | null
  diffState: ReviewDiffState
  filteredCount: number
  listRef: RefObject<FlatList<ReviewDiffLine> | null>
  screenState: ReviewScreenState
  initialLine?: number
  threads?: ReadonlyMap<string, PRCommentGroup[]>
  renderThread?: (group: PRCommentGroup) => ReactNode
  staleCommentIds: ReadonlySet<string>
  onAddNote: (lineNumber: number) => void
  onEditNote: (comment: DiffComment) => void
  onRetry: (() => void) | undefined
}

export function MobileDiffReviewBody({
  activeHunkIndex,
  commentsByLine,
  currentItem,
  diffState,
  filteredCount,
  listRef,
  screenState,
  initialLine,
  threads,
  renderThread,
  staleCommentIds,
  onAddNote,
  onEditNote,
  onRetry
}: Props) {
  useMobileColorScheme()
  const jumped = useRef(false)
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => new Set())
  const folds = useMemo(() => {
    const hidden = new Map<number, { start: number; count: number }>()
    if (diffState.kind !== 'ready') {
      return hidden
    }
    const lines = diffState.lines
    let start = 0
    for (let end = 0; end <= lines.length; end += 1) {
      const line = lines[end]
      if (
        line?.kind === 'context' &&
        line.newLineNumber !== undefined &&
        line.newLineNumber !== initialLine &&
        !commentsByLine.has(line.newLineNumber) &&
        !threads?.has(`new:${line.newLineNumber}`) &&
        !threads?.has(`old:${line.oldLineNumber}`)
      ) {
        continue
      }
      if (end - start > 9) {
        const fold = { start: start + 3, count: end - start - 6 }
        for (let index = fold.start; index < end - 3; index += 1) {
          hidden.set(index, fold)
        }
      }
      start = end + 1
    }
    return hidden
  }, [commentsByLine, diffState, initialLine, threads])
  useEffect(() => {
    if (jumped.current || !initialLine || diffState.kind !== 'ready') {
      return
    }
    const index = diffState.lines.findIndex((line) => line.newLineNumber === initialLine)
    if (index === -1) {
      return
    }
    jumped.current = true
    listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.16 })
  }, [diffState, initialLine, listRef])
  if (screenState.kind === 'loading') {
    return <CenteredState text="Loading review..." busy />
  }
  if (screenState.kind === 'error' || screenState.kind === 'unavailable') {
    return (
      <CenteredState
        title={screenState.kind === 'unavailable' ? 'Review Unavailable' : 'Unable to Load Review'}
        text={screenState.message}
        onRetry={onRetry}
      />
    )
  }
  if (filteredCount === 0) {
    return <CenteredState title="No Reviewable Changes" text="Try a different review filter." />
  }
  if (
    diffState.kind === 'loading' ||
    ('itemKey' in diffState && currentItem?.key !== diffState.itemKey)
  ) {
    return <CenteredState text="Loading diff..." busy muted />
  }
  if (diffState.kind === 'image') {
    return <DiffImage key={diffState.itemKey} dataUri={diffState.dataUri} />
  }
  if (diffState.kind !== 'ready') {
    return <DiffUnavailableState diffState={diffState} onRetry={onRetry} />
  }
  return (
    <FlatList
      ref={listRef}
      data={diffState.lines}
      keyExtractor={(_, index) => `${currentItem?.key ?? 'diff'}:${index}`}
      renderItem={({ item, index }) => {
        const fold = folds.get(index)
        const foldKey = fold ? `${currentItem?.diffIdentity}:${fold.start}` : ''
        const expanded = expandedFolds.has(foldKey)
        if (fold && !expanded && fold.start !== index) {
          return null
        }
        const lineNumber = item.newLineNumber ?? -1
        const active =
          activeHunkIndex !== null &&
          index >= (diffState.hunks[activeHunkIndex]?.startIndex ?? -1) &&
          index <= (diffState.hunks[activeHunkIndex]?.endIndex ?? -1)
        return (
          <View>
            {fold?.start === index ? (
              <Pressable
                style={styles.hunkButton}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() =>
                  setExpandedFolds((previous) => {
                    const next = new Set(previous)
                    if (expanded) {
                      next.delete(foldKey)
                    } else {
                      next.add(foldKey)
                    }
                    return next
                  })
                }
              >
                <Text style={styles.hunkButtonText}>
                  {expanded ? 'Collapse context' : `Show ${fold.count} unchanged lines`}
                </Text>
              </Pressable>
            ) : null}
            {!fold || expanded ? (
              <>
                <MobileDiffReviewLine
                  line={item}
                  comments={commentsByLine.get(lineNumber) ?? []}
                  staleCommentIds={staleCommentIds}
                  active={active}
                  onAddNote={onAddNote}
                  onEditNote={onEditNote}
                />
                {threads?.get(`old:${item.oldLineNumber}`)?.map((group) => renderThread?.(group))}
                {threads?.get(`new:${item.newLineNumber}`)?.map((group) => renderThread?.(group))}
              </>
            ) : null}
          </View>
        )
      }}
      contentContainerStyle={styles.diffList}
      onScrollToIndexFailed={(info) => {
        listRef.current?.scrollToOffset({
          offset: Math.max(0, info.averageItemLength * info.index),
          animated: true
        })
      }}
      ListFooterComponent={
        diffState.truncated ? (
          <Text style={styles.truncatedText}>Diff truncated for mobile preview.</Text>
        ) : null
      }
    />
  )
}

function DiffImage({ dataUri }: { dataUri: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return <CenteredState title="Binary Diff" text="This image cannot be displayed on mobile." />
  }
  return (
    <Image
      style={{ flex: 1, width: '100%' }}
      source={{ uri: dataUri }}
      resizeMode="contain"
      accessibilityLabel="Changed image"
      onError={() => setFailed(true)}
    />
  )
}

function DiffUnavailableState({
  diffState,
  onRetry
}: {
  diffState: ReviewDiffState
  onRetry: (() => void) | undefined
}) {
  const title =
    diffState.kind === 'binary'
      ? 'Binary Diff'
      : diffState.kind === 'too-large'
        ? 'Diff Too Large'
        : diffState.kind === 'deleted'
          ? 'Deleted File'
          : 'Diff Unavailable'
  const text =
    diffState.kind === 'binary'
      ? 'This file cannot be rendered as text on mobile.'
      : diffState.kind === 'too-large'
        ? 'This diff is too large for the mobile preview.'
        : diffState.kind === 'deleted'
          ? 'This file was deleted. Add a file note or mark it reviewed.'
          : diffState.kind === 'error'
            ? diffState.message
            : 'Select a file to review.'
  return <CenteredState title={title} text={text} onRetry={onRetry} />
}

function CenteredState({
  busy,
  muted,
  title,
  text,
  onRetry
}: {
  busy?: boolean
  muted?: boolean
  title?: string
  text: string
  onRetry?: () => void
}) {
  useMobileColorScheme()
  return (
    <View style={styles.state}>
      {busy ? (
        <ActivityIndicator color={muted ? colors.textSecondary : colors.textPrimary} />
      ) : null}
      {title ? <Text style={styles.stateTitle}>{title}</Text> : null}
      <Text style={styles.stateText}>{text}</Text>
      {onRetry ? (
        <Pressable
          style={({ pressed }) => [styles.retryButton, pressed && styles.buttonPressed]}
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel="Retry loading review"
        >
          <RefreshCw size={14} color={colors.textPrimary} strokeWidth={2.2} />
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
