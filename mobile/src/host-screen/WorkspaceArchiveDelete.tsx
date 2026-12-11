import { bytesToHex } from '@noble/hashes/utils'
import { sha256 } from '@noble/hashes/sha256'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import { FOLDER_ARCHIVE_REVIEW_VERSION } from '../../../src/shared/rpc-contract/folder-archive-review'
import type { RpcClient } from '../transport/rpc-client'
import type { Worktree } from '../worktree/workspace-list-types'
import { hostScreenStyles as styles } from './host-screen-styles'
import {
  folderWorkspaceArchiveGroups,
  folderWorkspaceArchiveList,
  workspaceArchiveReview,
  type ArchiveDeleteReview,
  type DirtyWorktreeRemoval
} from './workspace-row-operations'

async function readArchive(client: RpcClient, row: Worktree): Promise<ArchiveDeleteReview | null> {
  const scope = parseWorkspaceKey(row.worktreeId)
  if (scope?.type !== 'folder') {
    const reply = await workspaceArchiveReview.request(client, { repo: `id:${row.repoId}` })
    const { archiveReview } = workspaceArchiveReview.interpret(reply)
    if (archiveReview?.kind !== 'folder' || !archiveReview.script) {
      return archiveReview ?? null
    }
    if (!archiveReview.cwd) {
      return null
    }
    const runtimeId = reply._meta?.runtimeId
    const folderProof =
      typeof runtimeId === 'string' &&
      runtimeId.trim() &&
      archiveReview.returnsRemovalReceipt === true &&
      archiveReview.folderArchiveReviewVersion === FOLDER_ARCHIVE_REVIEW_VERSION &&
      archiveReview.registeredAt !== undefined &&
      /^[a-f0-9]{64}$/.test(archiveReview.hash)
        ? {
            runtimeId,
            target: { folderPath: archiveReview.cwd, registeredAt: archiveReview.registeredAt }
          }
        : undefined
    return { ...archiveReview, folderProof }
  }
  const [workspaceReply, groupReply] = await Promise.all([
    folderWorkspaceArchiveList.request(client),
    folderWorkspaceArchiveGroups.request(client)
  ])
  const { folderWorkspaces } = folderWorkspaceArchiveList.interpret(workspaceReply)
  const { groups, supportsFolderScripts, folderArchiveReviewVersion } =
    folderWorkspaceArchiveGroups.interpret(groupReply)
  const workspace = folderWorkspaces.find((entry) => entry.id === scope.folderWorkspaceId)
  const group = workspace && groups.find((entry) => entry.id === workspace.projectGroupId)
  if (!workspace || !group) {
    return null
  }
  const script = group.folderScripts?.archive.trim() || null
  const runtimeId = groupReply._meta?.runtimeId
  const folderProof =
    typeof runtimeId === 'string' &&
    runtimeId.trim() &&
    runtimeId === workspaceReply._meta?.runtimeId &&
    supportsFolderScripts === true &&
    folderArchiveReviewVersion === FOLDER_ARCHIVE_REVIEW_VERSION &&
    workspace.createdAt !== undefined
      ? {
          runtimeId,
          target: {
            folderPath: workspace.folderPath,
            registeredAt: workspace.createdAt,
            projectGroupId: workspace.projectGroupId
          }
        }
      : undefined
  return {
    kind: 'group-folder',
    script,
    hash: script ? bytesToHex(sha256(script)) : '',
    cwd: workspace.folderPath,
    folderProof
  }
}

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
  const [answer, setAnswer] = useState<{
    review: ArchiveDeleteReview | null
    client: RpcClient
    row: Worktree
    generation: number | undefined
    connectedAt: number | null
  } | null>(null)
  const answered = answer?.client === client && answer.row === row ? answer : null
  const [attempt, setAttempt] = useState<DeleteAttempt | null>(null)
  const currentAttempt = useRef<DeleteAttempt | null | undefined>(undefined)
  useLayoutEffect(() => {
    currentAttempt.current = null
    return () => {
      currentAttempt.current = undefined
    }
  }, [])
  const folder = row.workspaceKind === 'folder-workspace' || answered?.review?.kind === 'folder'
  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    const generation = client.getGeneration?.()
    const connectedAt = client.getLastConnectedAt()
    void readArchive(client, row).then(
      (review) => {
        if (active) {
          setAnswer({ review, client, row, generation, connectedAt })
        }
      },
      () => {
        if (active) {
          setAnswer({ review: null, client, row, generation, connectedAt })
        }
      }
    )
    return () => {
      active = false
    }
  }, [client, row])

  const verb = folder ? 'Remove' : 'Delete'
  const script = answered?.review?.script
  const folderArchiveUnavailable = Boolean(folder && script && !answered?.review?.folderProof)
  const dirty = attempt?.dirty
  const confirmationToken = dirty?.confirmationToken
  function remove(archive: ArchiveDeleteReview | null, token?: string): void {
    if (currentAttempt.current !== attempt || attempt?.pending) {
      return
    }
    if (
      folder &&
      (!answered ||
        !client ||
        answered.generation !== client.getGeneration?.() ||
        answered.connectedAt !== client.getLastConnectedAt())
    ) {
      onCancel()
      return
    }
    const pending = { archive, dirty: dirty ?? null, pending: true }
    currentAttempt.current = pending
    setAttempt(pending)
    void onRemove(archive, token).then((refusal) => {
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
    })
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
                style={styles.dirtyStatusScroll}
                nestedScrollEnabled
              >
                <Text selectable style={styles.dirtyStatusText}>
                  {dirty.dirtyStatus}
                </Text>
              </ScrollView>
            ) : null}
          </>
        ) : !client ? (
          <Text accessibilityRole="alert" style={styles.confirmMessage}>
            Reconnect to this workspace’s host to continue.
          </Text>
        ) : !answered ? (
          <Text style={styles.confirmMessage}>Checking archive settings…</Text>
        ) : folderArchiveUnavailable ? (
          <Text accessibilityRole="alert" style={styles.confirmMessage}>
            This host cannot confirm folder archive execution. You can remove the workspace without
            running the script.
          </Text>
        ) : script ? (
          <>
            <Text style={styles.confirmMessage}>
              Review the archive command before running it. Deletion stops if the command changes or
              fails.
            </Text>
            {answered.review?.cwd ? (
              <Text selectable style={styles.confirmMessage}>
                {`Runs in the shared folder: ${answered.review.cwd}`}
              </Text>
            ) : null}
            <Text selectable style={styles.confirmMessage}>
              {script}
            </Text>
          </>
        ) : answered.review === null ? (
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
        {!dirty && answered && (script || answered.review === null) ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt?.pending}
            style={[styles.confirmBtn, styles.confirmBtnCancel]}
            onPress={() => remove(null)}
          >
            <Text style={styles.confirmBtnCancelText}>{verb} without archive</Text>
          </Pressable>
        ) : null}
        {!dirty && answered?.review && !folderArchiveUnavailable ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt?.pending}
            style={[styles.confirmBtn, styles.confirmBtnDestructive]}
            onPress={() => remove(answered.review)}
          >
            <Text style={styles.confirmBtnDestructiveText}>
              {script ? `Run archive and ${verb.toLowerCase()}` : verb}
            </Text>
          </Pressable>
        ) : null}
        {attempt && confirmationToken ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt.pending}
            style={[styles.confirmBtn, styles.confirmBtnDestructive]}
            onPress={() => remove(attempt.archive, confirmationToken)}
          >
            <Text style={styles.confirmBtnDestructiveText}>Delete anyway</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
