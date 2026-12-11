import { bytesToHex } from '@noble/hashes/utils'
import { sha256 } from '@noble/hashes/sha256'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  FOLDER_ARCHIVE_REVIEW_VERSION
} from '../../../src/shared/rpc-contract/folder-archive-review'
import { isQuirkyYamlFieldWithinLimit } from '../../../src/shared/quirky-yaml-file-limit'
import { hostStatusProbe, readProbedHostStatus } from '../transport/host-status-probe-operations'
import type { RpcClient } from '../transport/rpc-client'
import type { Worktree } from '../worktree/workspace-list-types'
import { hostScreenStyles as styles } from './host-screen-styles'
import {
  groupFolderArchiveReview,
  workspaceArchiveReview,
  type ArchiveDeleteReview,
  type DirtyWorktreeRemoval
} from './workspace-row-operations'

const connectedRequest = { failWhenDisconnected: true }

type ArchiveOwnerSnapshot = {
  client: RpcClient
  row: Worktree
  isCurrent: () => boolean
}

async function readArchive(client: RpcClient, row: Worktree): Promise<ArchiveDeleteReview | null> {
  const scope = parseWorkspaceKey(row.worktreeId)
  const folder = row.workspaceKind === 'folder-workspace' || scope?.type === 'folder'
  const repoParams = { repo: `id:${row.repoId}` }
  if (!folder) {
    const { archiveReview } = workspaceArchiveReview.interpret(
      await workspaceArchiveReview.request(client, repoParams, connectedRequest)
    )
    return archiveReview?.kind === 'git' ? archiveReview : null
  }

  // This is the owner socket's authenticated device scope, not a capability advertised by its catalog.
  // The reviewed write is already available to runtime devices, not to mobile or delegated phones.
  const statusReply = await hostStatusProbe.request(client, undefined, connectedRequest)
  const runtimeId = statusReply._meta?.runtimeId
  if (
    typeof runtimeId !== 'string' ||
    !runtimeId.trim() ||
    readProbedHostStatus(statusReply)?.status?.deviceScope !== 'runtime'
  ) {
    return null
  }

  if (scope?.type !== 'folder') {
    const reply = await workspaceArchiveReview.request(client, repoParams, connectedRequest)
    const { archiveReview } = workspaceArchiveReview.interpret(reply)
    if (
      archiveReview?.kind !== 'folder' ||
      !archiveReview.cwd ||
      archiveReview.cwd !== row.path ||
      reply._meta?.runtimeId !== runtimeId ||
      archiveReview.returnsRemovalReceipt !== true ||
      archiveReview.folderArchiveReviewVersion !== FOLDER_ARCHIVE_REVIEW_VERSION ||
      archiveReview.registeredAt === undefined
    ) {
      return null
    }
    const { script, hash, cwd, registeredAt } = archiveReview
    if (
      script !== null &&
      (!script || !isQuirkyYamlFieldWithinLimit(script) || bytesToHex(sha256(script)) !== hash)
    ) {
      return null
    }
    return {
      kind: 'folder',
      script,
      hash,
      cwd,
      folderProof: { runtimeId, target: { folderPath: cwd, registeredAt } }
    }
  }

  const reply = await groupFolderArchiveReview.request(
    client,
    {
      scope: 'folder-workspace',
      folderWorkspaceId: scope.folderWorkspaceId,
      includeArchiveReview: true
    },
    connectedRequest
  )
  const { archiveReview } = groupFolderArchiveReview.interpret(reply).status
  if (
    !archiveReview ||
    reply._meta?.runtimeId !== runtimeId ||
    archiveReview.target.folderPath !== row.path ||
    (row.createdAt !== undefined && archiveReview.target.registeredAt !== row.createdAt)
  ) {
    return null
  }
  const { script, hash, target } = archiveReview
  if (
    script !== null &&
    (!script || !isQuirkyYamlFieldWithinLimit(script) || bytesToHex(sha256(script)) !== hash)
  ) {
    return null
  }
  return {
    kind: 'group-folder',
    script,
    hash,
    cwd: target.folderPath,
    folderProof: { runtimeId, target }
  }
}

function matchesFolderReview(
  review: ArchiveDeleteReview,
  current: ArchiveDeleteReview | null
): boolean {
  const proof = review.folderProof
  const currentProof = current?.folderProof
  return Boolean(
    proof &&
    current &&
    currentProof &&
    review.kind === current.kind &&
    review.script === current.script &&
    review.hash === current.hash &&
    proof.runtimeId === currentProof.runtimeId &&
    proof.target.folderPath === currentProof.target.folderPath &&
    proof.target.registeredAt === currentProof.target.registeredAt &&
    proof.target.projectGroupId === currentProof.target.projectGroupId
  )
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
  const [answer, setAnswer] = useState<
    (ArchiveOwnerSnapshot & { review: ArchiveDeleteReview | null }) | null
  >(null)
  const folder =
    row.workspaceKind === 'folder-workspace' || parseWorkspaceKey(row.worktreeId)?.type === 'folder'
  const [reviewChanged, setReviewChanged] = useState(false)
  const [attempt, setAttempt] = useState<DeleteAttempt | null>(null)
  const currentAttempt = useRef<DeleteAttempt | null | undefined>(undefined)
  useLayoutEffect(() => {
    currentAttempt.current = null
    return () => {
      currentAttempt.current = undefined
    }
  }, [])
  const answered = answer?.client === client && answer.row === row ? answer : null

  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    const generation = client.getGeneration?.()
    const connectedAt = client.getLastConnectedAt()
    const snapshot: ArchiveOwnerSnapshot = {
      client,
      row,
      isCurrent: () =>
        active &&
        client.getState() === 'connected' &&
        generation === client.getGeneration?.() &&
        connectedAt === client.getLastConnectedAt()
    }
    function invalidateOwner(): void {
      if (active && folder && !snapshot.isCurrent()) {
        active = false
        setReviewChanged(true)
      }
    }
    const unsubscribe = folder ? client.onStateChange(invalidateOwner) : undefined
    const settle = (review: ArchiveDeleteReview | null) => {
      invalidateOwner()
      if (active) {
        setAnswer({ ...snapshot, review })
      }
    }
    void readArchive(client, row).then(settle, () => settle(null))
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [client, folder, row])

  const verb = folder ? 'Remove' : 'Delete'
  const changed = reviewChanged || Boolean(folder && answered && !answered.isCurrent())
  const script = changed ? null : answered?.review?.script
  const dirty = attempt?.dirty
  const confirmationToken = dirty?.confirmationToken
  async function remove(archive: ArchiveDeleteReview | null, token?: string): Promise<void> {
    if (currentAttempt.current !== attempt || attempt?.pending) {
      return
    }
    if (folder && (changed || !answered?.isCurrent())) {
      setReviewChanged(true)
      return
    }
    const pending = { archive, dirty: dirty ?? null, pending: true }
    currentAttempt.current = pending
    setAttempt(pending)
    if (folder && archive?.script && answered) {
      const current = await readArchive(answered.client, row).catch(() => null)
      if (currentAttempt.current !== pending) {
        return
      }
      if (!answered.isCurrent() || !matchesFolderReview(archive, current)) {
        setReviewChanged(true)
        return
      }
    }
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
        ) : changed ? (
          <Text accessibilityRole="alert" style={styles.confirmMessage}>
            {FOLDER_ARCHIVE_REVIEW_CHANGED}
          </Text>
        ) : !answered ? (
          <Text style={styles.confirmMessage}>Checking archive settings…</Text>
        ) : folder && !answered.review ? (
          <Text accessibilityRole="alert" style={styles.confirmMessage}>
            Review and run the archive on the owning desktop, or remove the workspace without it.
          </Text>
        ) : script ? (
          <>
            <Text style={styles.confirmMessage}>
              {folder
                ? 'Review the archive script. Removal stops if the script or folder changes, or if the script fails.'
                : 'Review the archive command before running it. Deletion stops if the command changes or fails.'}
            </Text>
            {answered.review?.cwd ? (
              <Text selectable style={styles.confirmMessage}>
                {`Runs in the shared folder: ${answered.review.cwd}`}
              </Text>
            ) : null}
            {folder ? (
              <ScrollView style={styles.removalReviewScroll} nestedScrollEnabled>
                <Text selectable style={styles.removalReviewText}>
                  {script}
                </Text>
              </ScrollView>
            ) : (
              <Text selectable style={styles.confirmMessage}>
                {script}
              </Text>
            )}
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
        {!dirty && !changed && answered && (script || answered.review === null) ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt?.pending}
            style={[styles.confirmBtn, styles.confirmBtnCancel]}
            onPress={() => void remove(null)}
          >
            <Text style={styles.confirmBtnCancelText}>{verb} without archive</Text>
          </Pressable>
        ) : null}
        {!dirty && !changed && answered?.review ? (
          <Pressable
            accessibilityRole="button"
            disabled={attempt?.pending}
            style={[styles.confirmBtn, styles.confirmBtnDestructive]}
            onPress={() => void remove(answered.review)}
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
            onPress={() => void remove(attempt.archive, confirmationToken)}
          >
            <Text style={styles.confirmBtnDestructiveText}>Delete anyway</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
