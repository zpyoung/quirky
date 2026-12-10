import { bytesToHex } from '@noble/hashes/utils'
import { sha256 } from '@noble/hashes/sha256'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { parseWorkspaceKey } from '../../../src/shared/workspace-scope'
import type { RpcClient } from '../transport/rpc-client'
import type { Worktree } from '../worktree/workspace-list-types'
import { hostScreenStyles as styles } from './host-screen-styles'
import {
  folderWorkspaceArchiveGroups,
  folderWorkspaceArchiveList,
  workspaceArchiveReview,
  type ArchiveDeleteReview
} from './workspace-row-operations'

async function readArchive(client: RpcClient, row: Worktree): Promise<ArchiveDeleteReview | null> {
  const scope = parseWorkspaceKey(row.worktreeId)
  if (scope?.type !== 'folder') {
    const { archiveReview } = workspaceArchiveReview.interpret(
      await workspaceArchiveReview.request(client, { repo: `id:${row.repoId}` })
    )
    return archiveReview ?? null
  }
  const [workspaceReply, groupReply] = await Promise.all([
    folderWorkspaceArchiveList.request(client),
    folderWorkspaceArchiveGroups.request(client)
  ])
  const { folderWorkspaces } = folderWorkspaceArchiveList.interpret(workspaceReply)
  const { groups } = folderWorkspaceArchiveGroups.interpret(groupReply)
  const workspace = folderWorkspaces.find((entry) => entry.id === scope.folderWorkspaceId)
  const group = workspace && groups.find((entry) => entry.id === workspace.projectGroupId)
  if (!group) {
    return null
  }
  const script = group.folderScripts?.archive.trim() || null
  return { kind: 'group-folder', script, hash: script ? bytesToHex(sha256(script)) : '' }
}

export function WorkspaceArchiveDelete({
  client,
  row,
  onRemove,
  onCancel
}: {
  client: RpcClient | null
  row: Worktree
  onRemove: (review: ArchiveDeleteReview | null) => void
  onCancel: () => void
}) {
  const [read, setRead] = useState<{ owner: RpcClient; review: ArchiveDeleteReview | null } | null>(
    null
  )
  const submitting = useRef(false)
  const answered = read && read.owner === client ? read : null
  const folder = row.workspaceKind === 'folder-workspace' || answered?.review?.kind === 'folder'
  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    void readArchive(client, row).then(
      (review) => {
        if (active) {
          setRead({ owner: client, review })
        }
      },
      () => {
        if (active) {
          setRead({ owner: client, review: null })
        }
      }
    )
    return () => {
      active = false
    }
  }, [client, row])

  const verb = folder ? 'Remove' : 'Delete'
  const script = answered?.review?.script
  function remove(review: ArchiveDeleteReview | null): void {
    if (!submitting.current) {
      submitting.current = true
      onRemove(review)
    }
  }
  return (
    <View>
      <View style={styles.confirmContent}>
        <Text style={styles.confirmTitle}>{verb} workspace</Text>
        <Text style={styles.confirmMessage}>
          {verb} “{row.displayName || row.repo}”?{' '}
          {folder ? 'The folder and its files stay on disk.' : ''}
        </Text>
        {!client ? (
          <Text accessibilityRole="alert" style={styles.confirmMessage}>
            Reconnect to this workspace’s host to continue.
          </Text>
        ) : !answered ? (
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
          onPress={onCancel}
        >
          <Text style={styles.confirmBtnCancelText}>Cancel</Text>
        </Pressable>
        {answered && (script || answered.review === null) ? (
          <Pressable
            accessibilityRole="button"
            style={[styles.confirmBtn, styles.confirmBtnCancel]}
            onPress={() => remove(null)}
          >
            <Text style={styles.confirmBtnCancelText}>{verb} without archive</Text>
          </Pressable>
        ) : null}
        {answered?.review ? (
          <Pressable
            accessibilityRole="button"
            style={[styles.confirmBtn, styles.confirmBtnDestructive]}
            onPress={() => remove(answered.review)}
          >
            <Text style={styles.confirmBtnDestructiveText}>
              {script ? `Run archive and ${verb.toLowerCase()}` : verb}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
