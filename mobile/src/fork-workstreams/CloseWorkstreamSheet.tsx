import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { WorkspaceKey } from '../../../src/shared/folder-workspace-types'
import {
  closePreviewMemberLabel,
  closeRemovalKeys,
  initialCloseRemoval,
  isRemovableCloseMember,
  isUnsafeCloseMember,
  WORKSTREAM_CLOSE_PREVIEW_TIMEOUT_MS,
  workstreamCloseTimeoutMs
} from '../../../src/shared/fork-workstreams/close-workstream-selection'
import type { ClosePreviewMember } from '../../../src/shared/fork-workstreams/workstream-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import {
  commitWorkstreamClose,
  getWorkstream,
  previewWorkstreamClose
} from './workstream-management-rpc'

function MemberRow({
  entry,
  checked,
  disabled,
  onChange
}: {
  entry: ClosePreviewMember
  checked: boolean
  disabled: boolean
  onChange: () => void
}) {
  const removable = isRemovableCloseMember(entry)
  const name = closePreviewMemberLabel(entry) ?? 'Workspace name unavailable'
  const badge = entry.member.workspaceKey.startsWith('folder:')
    ? 'Folder'
    : entry.repoLabel?.trim() || 'Repository unavailable'
  const dirty =
    entry.dirtyFileCount === 'unknown'
      ? 'changes unknown'
      : `${entry.dirtyFileCount} modified ${entry.dirtyFileCount === 1 ? 'file' : 'files'}`
  const unpushed =
    entry.unpushedCommitCount === 'unknown'
      ? 'unpushed commits unknown'
      : `${entry.unpushedCommitCount} unpushed ${entry.unpushedCommitCount === 1 ? 'commit' : 'commits'}`
  const review = entry.review === 'none' ? 'No PR' : `PR ${entry.review}`
  return (
    <Pressable
      style={styles.member}
      accessibilityRole="checkbox"
      accessibilityLabel={`Remove ${name}`}
      accessibilityState={{ checked, disabled: !removable || disabled }}
      disabled={!removable || disabled}
      onPress={onChange}
    >
      <View style={styles.memberHeading}>
        <Text style={styles.memberName}>{name}</Text>
        <Text style={[styles.detail, checked && styles.warning]}>
          {!removable ? 'Detach only' : checked ? 'Remove' : 'Keep'}
        </Text>
      </View>
      <Text style={[styles.detail, styles.memberBadge]}>{badge}</Text>
      {removable ? <Text style={styles.detail}>{`${review} · ${dirty} · ${unpushed}`}</Text> : null}
      {isUnsafeCloseMember(entry) ? (
        <Text style={styles.warning}>
          Work may exist only here. Keep this worktree to leave it on disk.
        </Text>
      ) : null}
    </Pressable>
  )
}

export function CloseWorkstreamSheet({
  client,
  id,
  title,
  connected,
  onDismiss,
  onClosed
}: {
  client: RpcClient
  id: string
  title: string
  connected: boolean
  onDismiss: () => void
  onClosed: () => void
}) {
  const insets = useSafeAreaInsets()
  const [members, setMembers] = useState<ClosePreviewMember[] | null>(null)
  const [checked, setChecked] = useState<ReadonlySet<WorkspaceKey>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const commitInProgress = useRef(false)

  useEffect(() => {
    if (!connected || commitInProgress.current) {
      return
    }
    let active = true
    void runRpcOperation(
      client,
      previewWorkstreamClose,
      { id },
      {
        timeoutMs: WORKSTREAM_CLOSE_PREVIEW_TIMEOUT_MS
      }
    ).then(
      ({ members: rows }) => {
        if (active) {
          setMembers(rows)
          setChecked(initialCloseRemoval(rows))
        }
      },
      () => {
        if (active) {
          setError('Couldn’t check the worktrees.')
        }
      }
    )
    return () => {
      active = false
    }
  }, [client, connected, id, previewAttempt])

  const removeWorkspaceKeys = members ? closeRemovalKeys(members, checked) : []
  const confirmLabel = submitting
    ? 'Closing…'
    : removeWorkspaceKeys.length > 0
      ? `Remove ${removeWorkspaceKeys.length} and close`
      : 'Close workstream'
  const dismiss = () => {
    if (!commitInProgress.current) {
      onDismiss()
    }
  }
  const commit = async () => {
    if (commitInProgress.current || members === null || !connected || error) {
      return
    }
    commitInProgress.current = true
    setSubmitting(true)
    try {
      const { workstream } = await runRpcOperation(
        client,
        commitWorkstreamClose,
        {
          id,
          removeWorkspaceKeys
        },
        {
          failWhenDisconnected: true,
          timeoutMs: workstreamCloseTimeoutMs(removeWorkspaceKeys.length)
        }
      )
      if (workstream.archivedAt !== null) {
        onClosed()
        return
      }
    } catch {
      const result = await runRpcOperation(
        client,
        getWorkstream,
        { id },
        {
          failWhenDisconnected: true
        }
      ).catch(() => null)
      if (result && result.workstream.archivedAt !== null) {
        onClosed()
        return
      }
    }
    setMembers(null)
    setError(
      'Couldn’t confirm that the workstream closed. Check the worktrees before trying again.'
    )
    commitInProgress.current = false
    setSubmitting(false)
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={dismiss}>
      <View style={[styles.page, { paddingBottom: insets.bottom + spacing.md }]}>
        <Text accessibilityRole="header" style={styles.title}>{`Close ${title}`}</Text>
        <Text style={styles.detail}>
          Selected worktrees are removed. The workstream and its folder are archived.
        </Text>
        {!connected ? <Text style={styles.detail}>Reconnect to close this workstream.</Text> : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        {members === null && connected && !error ? (
          <ActivityIndicator color={colors.textSecondary} />
        ) : null}
        {members?.length === 0 ? (
          <Text style={styles.detail}>This workstream has no members.</Text>
        ) : null}
        <ScrollView contentContainerStyle={styles.members}>
          {members?.map((entry) => {
            const key = entry.member.workspaceKey
            return (
              <MemberRow
                key={key}
                entry={entry}
                checked={checked.has(key)}
                disabled={!connected || submitting}
                onChange={() =>
                  setChecked((current) => {
                    const next = new Set(current)
                    if (!next.delete(key)) {
                      next.add(key)
                    }
                    return next
                  })
                }
              />
            )
          })}
        </ScrollView>
        <View style={styles.buttons}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            disabled={submitting}
            style={styles.button}
            onPress={dismiss}
          >
            <Text style={styles.detail}>Cancel</Text>
          </Pressable>
          {error ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Check worktrees again"
              disabled={!connected}
              style={styles.button}
              onPress={() => {
                setError(null)
                setPreviewAttempt((attempt) => attempt + 1)
              }}
            >
              <Text style={styles.action}>Check worktrees again</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={confirmLabel}
              disabled={!connected || members === null || submitting}
              style={[styles.button, removeWorkspaceKeys.length > 0 && styles.destructive]}
              onPress={() => void commit()}
            >
              <Text style={removeWorkspaceKeys.length > 0 ? styles.onDestructive : styles.action}>
                {confirmLabel}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  page: { flex: 1, padding: spacing.lg, gap: spacing.md, backgroundColor: colors.bgBase },
  title: { fontSize: typography.titleSize, fontWeight: '600', color: colors.textPrimary },
  detail: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.bodySize, color: colors.statusRed },
  warning: { fontSize: typography.metaSize, color: colors.statusAmber },
  members: { gap: spacing.sm },
  member: {
    padding: spacing.md,
    gap: spacing.xs,
    backgroundColor: colors.bgPanel,
    borderColor: colors.borderSubtle,
    borderWidth: 1,
    borderRadius: radii.card
  },
  memberHeading: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  memberName: { flex: 1, fontSize: typography.bodySize, color: colors.textPrimary },
  memberBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.xs,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button
  },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
  button: { padding: spacing.md, borderRadius: radii.button },
  destructive: { backgroundColor: colors.statusRed },
  onDestructive: { fontSize: typography.bodySize, fontWeight: '600', color: colors.onStatusRed },
  action: { fontSize: typography.bodySize, fontWeight: '600', color: colors.accent }
}))
