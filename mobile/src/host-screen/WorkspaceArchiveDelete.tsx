import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import type { RpcClient } from '../transport/rpc-client'
import type { Worktree } from '../worktree/workspace-list-types'
import { hostScreenStyles as styles } from './host-screen-styles'
import {
  workspaceArchiveReview,
  type ArchiveDeleteReview,
  type DirtyWorktreeRemoval
} from './workspace-row-operations'

type DeleteAttempt = {
  archive: ArchiveDeleteReview | null
  dirty: DirtyWorktreeRemoval | null
  pending: boolean
}

export function WorkspaceArchiveDelete({
  client,
  row,
  onRemove,
  onComplete,
  onCancel
}: {
  client: RpcClient | null
  row: Worktree
  onRemove: (
    review: ArchiveDeleteReview | null,
    dirtyConfirmationToken?: string
  ) => Promise<DirtyWorktreeRemoval | undefined>
  onComplete: () => void
  onCancel: () => void
}) {
  const [review, setReview] = useState<ArchiveDeleteReview | null>()
  const folder =
    row.workspaceKind === 'folder-workspace' || parseWorkspaceKey(row.worktreeId)?.type === 'folder'
  const [attempt, setAttempt] = useState<DeleteAttempt | null>(null)
  const currentAttempt = useRef<DeleteAttempt | null | undefined>(undefined)
  useLayoutEffect(() => {
    currentAttempt.current = null
    return () => {
      currentAttempt.current = undefined
    }
  }, [])
  useEffect(() => {
    if (!client || folder) {
      return
    }
    let active = true
    const settle = (value: ArchiveDeleteReview | null) => {
      if (active) {
        setReview(value)
      }
    }
    void workspaceArchiveReview
      .request(client, { repo: `id:${row.repoId}` }, { failWhenDisconnected: true })
      .then((reply) => workspaceArchiveReview.interpret(reply).archiveReview)
      .then(
        (value) => settle(value?.kind === 'git' ? value : null),
        () => settle(null)
      )
    return () => {
      active = false
    }
  }, [client, folder, row.repoId])

  const verb = folder ? 'Remove' : 'Delete'
  const script = review?.script
  const dirty = attempt?.dirty
  const confirmationToken = dirty?.confirmationToken
  async function remove(archive: ArchiveDeleteReview | null, token?: string): Promise<void> {
    if (!client || currentAttempt.current !== attempt || attempt?.pending) {
      return
    }
    const pending = { archive, dirty: dirty ?? null, pending: true }
    currentAttempt.current = pending
    setAttempt(pending)
    const refusal = await onRemove(archive, token)
    if (currentAttempt.current !== pending) {
      return
    }
    if (!refusal) {
      onComplete()
      return
    }
    const next = { archive, dirty: refusal, pending: false }
    currentAttempt.current = next
    setAttempt(next)
  }
  return (
    <View>
      <View style={styles.confirmContent}>
        <Text style={styles.confirmTitle}>
          {dirty ? 'Review uncommitted changes' : `${verb} workspace`}
        </Text>
        <Text style={styles.confirmMessage}>
          {verb} “{row.displayName || row.repo}”?{' '}
          {folder ? 'The folder and its files stay on disk.' : ''}
        </Text>
        {dirty ? (
          <>
            <Text accessibilityRole="alert" style={styles.confirmMessage}>
              {confirmationToken
                ? 'Deleting this workspace will discard these changes.'
                : 'Review and delete this workspace in the desktop app.'}
            </Text>
            {dirty.dirtyStatus ? (
              <ScrollView
                key={dirty.confirmationToken}
                style={styles.removalReviewScroll}
                nestedScrollEnabled
              >
                <Text selectable style={styles.removalReviewText}>
                  {dirty.dirtyStatus}
                </Text>
              </ScrollView>
            ) : null}
          </>
        ) : !client ? (
          <Text accessibilityRole="alert" style={styles.confirmMessage}>
            Reconnect to this workspace’s host to continue.
          </Text>
        ) : folder ? (
          <Text style={styles.confirmMessage}>
            Use the owning desktop to review and run the archive script.
          </Text>
        ) : review === undefined ? (
          <Text style={styles.confirmMessage}>Checking archive settings…</Text>
        ) : script ? (
          <>
            <Text style={styles.confirmMessage}>
              Review the archive command before running it. Deletion stops if the command changes or
              fails.
            </Text>
            <Text selectable style={styles.confirmMessage}>
              {script}
            </Text>
          </>
        ) : review === null ? (
          <Text style={styles.confirmMessage}>
            Quirky could not verify archive settings. Use the desktop to review the archive hook, or
            continue without an archive.
          </Text>
        ) : null}
      </View>
      <View style={styles.confirmButtons}>
        <Pressable
          accessibilityRole="button"
          style={[styles.confirmBtn, styles.confirmBtnCancel]}
          onPress={() => {
            currentAttempt.current = undefined
            onCancel()
          }}
        >
          <Text style={styles.confirmBtnCancelText}>Cancel</Text>
        </Pressable>
        {client && !dirty && (folder || script || review === null) ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt?.pending}
            style={[
              styles.confirmBtn,
              folder ? styles.confirmBtnDestructive : styles.confirmBtnCancel
            ]}
            onPress={() => void remove(null)}
          >
            <Text style={folder ? styles.confirmBtnDestructiveText : styles.confirmBtnCancelText}>
              {verb} without archive
            </Text>
          </Pressable>
        ) : null}
        {client && !folder && !dirty && review ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt?.pending}
            style={[styles.confirmBtn, styles.confirmBtnDestructive]}
            onPress={() => void remove(review)}
          >
            <Text style={styles.confirmBtnDestructiveText}>
              {script ? 'Run archive and delete' : 'Delete'}
            </Text>
          </Pressable>
        ) : null}
        {attempt && confirmationToken ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt.pending}
            style={[styles.confirmBtn, styles.confirmBtnDestructive]}
            onPress={() => void remove(attempt.archive, confirmationToken)}
          >
            <Text style={styles.confirmBtnDestructiveText}>Delete anyway</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
