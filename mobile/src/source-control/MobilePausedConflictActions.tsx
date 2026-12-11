import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ConfirmModal } from '../components/ConfirmModal'
import type { MobileGitStatusEntry } from './mobile-git-status'
import type { MobileSourceControlState } from './use-mobile-source-control-state'
import { styles } from './mobile-source-control-styles'
import type { GitPausedOperation } from '../../../src/shared/git-paused-operation'

export function MobilePausedConflictActions({ state }: { state: MobileSourceControlState }) {
  const { status, pausedOperationsSupported, busyAction, connState, runPausedOperation } = state
  const operation = status?.conflictOperation
  const canContinue =
    operation === 'merge' ||
    operation === 'rebase' ||
    operation === 'cherry-pick' ||
    operation === 'revert'
  const unresolved = status?.entries.some((entry) => entry.conflictStatus === 'unresolved') === true
  if (!canContinue && !unresolved) {
    return null
  }
  if (!pausedOperationsSupported) {
    return (
      <Text style={styles.stateText}>
        Update the workspace host to resolve conflicts or continue here.
      </Text>
    )
  }
  if (!canContinue || unresolved || status?.didHitLimit) {
    return null
  }
  return (
    <Pressable
      style={styles.bulkButton}
      accessibilityRole="button"
      disabled={busyAction != null || connState !== 'connected'}
      onPress={() => void runPausedOperation({ action: 'continue' })}
    >
      <Text style={styles.bulkButtonText}>
        {busyAction === 'continue-operation'
          ? 'Continuing…'
          : operation === 'merge'
            ? 'Complete merge'
            : `Continue ${operation}`}
      </Text>
    </Pressable>
  )
}

export function MobileConflictFileActions({
  entry,
  disabled,
  run,
  readReceipt
}: {
  entry: MobileGitStatusEntry
  disabled: boolean
  run: MobileSourceControlState['runPausedOperation']
  readReceipt?: () => Promise<GitPausedOperation | null>
}) {
  const [confirmDelete, setConfirmDelete] = useState<{ confirm: () => void } | null>(null)
  const [readingReceipt, setReadingReceipt] = useState(false)
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const deleteModify =
    entry.conflictKind === 'deleted_by_us' || entry.conflictKind === 'deleted_by_them'
  return (
    <View style={styles.rowActions}>
      <Pressable
        style={styles.bulkButton}
        disabled={disabled}
        accessibilityRole="button"
        onPress={() =>
          void run({ action: deleteModify ? 'keep-file' : 'mark-resolved', path: entry.path })
        }
      >
        <Text style={styles.bulkButtonText}>{deleteModify ? 'Keep file' : 'Mark resolved'}</Text>
      </Pressable>
      {deleteModify && readReceipt ? (
        <Pressable
          style={styles.bulkButton}
          disabled={disabled || readingReceipt}
          accessibilityRole="button"
          onPress={() => {
            setReadingReceipt(true)
            setReceiptError(null)
            void readReceipt()
              .then((operation) => {
                setConfirmDelete({
                  confirm: () =>
                    void run({ action: 'accept-deletion', path: entry.path, operation })
                })
              })
              .catch((error: unknown) => {
                setReceiptError(
                  error instanceof Error ? error.message : 'Could not read the Git operation.'
                )
              })
              .finally(() => setReadingReceipt(false))
          }}
        >
          <Text style={styles.abortText}>Accept deletion</Text>
        </Pressable>
      ) : null}
      {receiptError ? (
        <Text accessibilityRole="alert" style={styles.actionErrorText}>
          {receiptError}
        </Text>
      ) : null}
      {confirmDelete ? (
        <ConfirmModal
          visible
          title="Accept deletion?"
          message={`This deletes ${entry.path} and stages its deletion.`}
          confirmLabel="Accept deletion"
          destructive
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            setConfirmDelete(null)
            if (!disabled) {
              confirmDelete.confirm()
            }
          }}
        />
      ) : null}
    </View>
  )
}
