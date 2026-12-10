import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { useClipboardWriter } from '../platform/clipboard'
import { normalizePRHeadSha } from '../../../src/shared/github/pull-request-head-sha'
import type { MobileGitHistoryResult } from './git-history-reply-schema'
import { openMobilePrUrl } from '../components/mobile-pr-url'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { ConnectionState } from '../transport/types'
import type { RpcClient } from '../transport/rpc-client'
import { useForceReconnect } from '../transport/host-client-hooks'
import { connectionRetryAction } from '../transport/connection-retry-action'
import { gitCommitCompareRead } from './mobile-git-read-operations'
import type { MobileGitChangedFile } from './git-compare-reply-schema'
import {
  fetchMobileGitHistory,
  mapMobileCommitRows,
  type MobileCommitRow
} from './mobile-git-history'
import { resolveMobileHistoryScreenView } from './mobile-history-screen-state'

type CommitFilesState = {
  files?: MobileGitChangedFile[]
  error?: string
}

type Props = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  // Needed so Retry can revive a parked reconnect loop (STA-1511 / #5049).
  hostId: string
  bottomInset: number
  // Bumped by the hub header refresh so History reloads without remounting.
  refreshNonce?: number
  baseRef?: string
  onOpenFile?: (commitOid: string, filePath: string) => void
  onPush?: () => void
  onUpdateBranch?: (baseRef: string) => void
  busy?: boolean
}

// Headerless commit-history list. Extracted from the /history route so the hub's
// History segment and the standalone route render the same body over one code path.
// Memoized: it stays mounted (hidden) while the Changes segment is active, and must
// not re-reconcile its FlatList on every commit-message keystroke re-render.
export const MobileGitHistoryList = memo(function MobileGitHistoryList({
  client,
  connState,
  worktreeId,
  hostId,
  bottomInset,
  refreshNonce = 0,
  baseRef,
  onOpenFile,
  onPush,
  onUpdateBranch,
  busy = false
}: Props) {
  const colorScheme = useMobileColorScheme()
  const clipboard = useClipboardWriter()
  const [clipboardError, setClipboardError] = useState<string | null>(null)
  const forceReconnect = useForceReconnect()
  const [rows, setRows] = useState<MobileCommitRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [filesById, setFilesById] = useState<Record<string, CommitFilesState>>({})
  const [filesReloadNonce, setFilesReloadNonce] = useState(0)
  const [page, setPage] = useState<MobileGitHistoryResult | null>(null)
  const [paging, setPaging] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)
  const generation = useRef(0)
  const pagingLock = useRef(false)

  // Host or worktree identity change must wipe history immediately — even while
  // disconnected — so a kept-mounted hub segment never shows another tree's commits.
  useEffect(() => {
    setRows(null)
    setError(null)
    setExpanded(null)
    setFilesById({})
    setPage(null)
  }, [hostId, worktreeId])

  useEffect(() => {
    let active = true
    generation.current += 1
    pagingLock.current = false
    setPaging(false)
    setPageError(null)
    if (!client || connState !== 'connected' || !worktreeId) {
      // Why: leave already-loaded rows (and expand state) alone across a drop —
      // resolveMobileHistoryScreenView keeps them visible (STA-1511).
      return
    }
    // Why (F10): clear only the error (it wins render precedence, so a stale one would outlive a
    // successful retry) — the loaded rows stay up until fresh ones land instead of flashing empty.
    setError(null)
    void (async () => {
      try {
        const result = await fetchMobileGitHistory(
          client,
          worktreeId,
          50,
          baseRef ? { baseRef } : undefined
        )
        if (active) {
          setPage(result)
          setRows(mapMobileCommitRows(result, Date.now()))
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load history')
        }
      }
    })()
    return () => {
      active = false
      generation.current += 1
    }
  }, [baseRef, client, connState, hostId, reloadNonce, refreshNonce, worktreeId])

  async function loadMore() {
    if (
      !client ||
      connState !== 'connected' ||
      !baseRef ||
      !page?.branch ||
      !page.hasMore ||
      pagingLock.current
    ) {
      return
    }
    const lease = generation.current
    const skip = page.branch.skip + page.items.length
    pagingLock.current = true
    setPaging(true)
    setPageError(null)
    try {
      const next = await fetchMobileGitHistory(client, worktreeId, 50, { baseRef, skip })
      if (lease !== generation.current) {
        return
      }
      if (
        next.branch?.skip !== skip ||
        next.branch.headOid !== page.branch.headOid ||
        next.branch.baseRef.revision !== page.branch.baseRef.revision
      ) {
        setPageError('The branch changed. Refresh commits before loading more.')
        setPage(null)
        return
      }
      setRows((previous) => [...(previous ?? []), ...mapMobileCommitRows(next, Date.now())])
      setPage(next)
    } catch (err) {
      if (lease === generation.current) {
        setPageError(err instanceof Error ? err.message : 'Unable to load more commits')
      }
    } finally {
      if (lease === generation.current) {
        pagingLock.current = false
        setPaging(false)
      }
    }
  }

  // Why: retrying the fetch is useless while the transport's reconnect loop
  // is parked at its backoff cap — revive the connection instead (mirrors
  // MobileSourceControlPanel / issue #5049). The load effect re-runs via
  // connState once the fresh client connects.
  const retryAction = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload: () => setReloadNonce((n) => n + 1)
  })
  const retry =
    retryAction === null
      ? null
      : () => {
          setError(null)
          retryAction()
        }

  const toggleCommit = useCallback((row: MobileCommitRow) => {
    setExpanded((current) => (current === row.id ? null : row.id))
  }, [])

  // Why (F10): the expanded commit's files load here, not in the tap handler, so a row expanded
  // during an outage refetches on reconnect instead of caching the outage's answer forever.
  useEffect(() => {
    if (!expanded || !client || connState !== 'connected') {
      return
    }
    const commitId = expanded
    let stale = false
    setFilesById((prev) => ({ ...prev, [commitId]: { files: prev[commitId]?.files } }))
    void gitCommitCompareRead
      .request(client, { worktree: `id:${worktreeId}`, commitId })
      .then((reply) => {
        const compared = gitCommitCompareRead.interpret(reply)
        if (!stale) {
          setFilesById((prev) => ({ ...prev, [commitId]: { files: compared.entries } }))
        }
      })
      .catch((err) => {
        if (!stale) {
          setFilesById((prev) => ({
            ...prev,
            [commitId]: {
              files: prev[commitId]?.files,
              error: err instanceof Error ? err.message : 'Unable to load commit files'
            }
          }))
        }
      })
    return () => {
      stale = true
    }
  }, [client, connState, expanded, filesReloadNonce, hostId, refreshNonce, worktreeId])

  const connected = client !== null && connState === 'connected'

  const renderCommit = useCallback(
    ({ item }: { item: MobileCommitRow }) => {
      const filesState = filesById[item.id]
      const files = filesState?.files
      const isOpen = expanded === item.id
      return (
        <View style={styles.commit}>
          <Pressable
            style={({ pressed }) => [styles.commitHeader, pressed && styles.commitHeaderPressed]}
            onPress={() => toggleCommit(item)}
          >
            {isOpen ? (
              <ChevronDown size={14} color={colors.textMuted} />
            ) : (
              <ChevronRight size={14} color={colors.textMuted} />
            )}
            <View style={styles.commitMain}>
              <Text style={styles.commitSubject} numberOfLines={1}>
                {item.subject}
              </Text>
              <Text style={styles.commitMeta} numberOfLines={1}>
                {item.shortId} · {item.author} · {item.relativeTime}
                {item.pushed === undefined
                  ? null
                  : item.pushed
                    ? ' · On upstream'
                    : ' · Not pushed'}
              </Text>
            </View>
          </Pressable>
          {isOpen ? (
            <View style={styles.files}>
              {item.message && item.message !== item.subject ? (
                <Text style={styles.commitSubject} selectable>
                  {item.message}
                </Text>
              ) : null}
              {filesState?.error ? (
                <View>
                  <Text style={styles.empty}>{filesState.error}</Text>
                  {connected || retryAction ? (
                    <Pressable
                      style={styles.retryButton}
                      accessibilityLabel="Retry commit files"
                      onPress={() => {
                        if (connState !== 'connected') {
                          retryAction?.()
                        } else {
                          setFilesReloadNonce((value) => value + 1)
                        }
                      }}
                    >
                      <Text style={styles.retryText}>Retry</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              {files === undefined && !filesState?.error ? (
                connected ? (
                  <ActivityIndicator size="small" color={colors.textSecondary} />
                ) : (
                  <Text style={styles.empty}>Waiting for desktop...</Text>
                )
              ) : null}
              {files !== undefined ? (
                files.length === 0 ? (
                  <Text style={styles.empty}>No file changes</Text>
                ) : (
                  files.map((file) => (
                    <Pressable
                      key={file.path}
                      style={styles.fileRow}
                      disabled={!onOpenFile || !normalizePRHeadSha(item.id)}
                      accessibilityRole={onOpenFile ? 'button' : undefined}
                      onPress={() => onOpenFile?.(item.id, file.path)}
                    >
                      <Text style={styles.filePath} numberOfLines={1}>
                        {file.path}
                      </Text>
                      <Text style={styles.fileStat}>
                        {file.added ? <Text style={styles.add}>+{file.added} </Text> : null}
                        {file.removed ? <Text style={styles.del}>-{file.removed}</Text> : null}
                      </Text>
                    </Pressable>
                  ))
                )
              ) : null}
            </View>
          ) : null}
        </View>
      )
    },
    [colorScheme, connected, connState, expanded, filesById, onOpenFile, retryAction, toggleCommit]
  )

  const view = resolveMobileHistoryScreenView({ connected, rows, error })

  if (view.kind === 'error' || view.kind === 'waiting') {
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {view.kind === 'waiting' ? 'Waiting for desktop...' : view.message}
        </Text>
        {retry ? (
          <Pressable style={styles.retryButton} onPress={retry} accessibilityLabel="Retry">
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        ) : null}
      </View>
    )
  }
  if (view.kind === 'loading') {
    return (
      <View style={styles.state}>
        <ActivityIndicator color={colors.textSecondary} />
      </View>
    )
  }
  if (view.kind === 'empty') {
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {page?.branch ? `No commits ahead of ${page.branch.baseRef.name}.` : 'No commits.'}
        </Text>
      </View>
    )
  }
  return (
    <FlatList
      data={expanded ? view.rows.filter((row) => row.id === expanded) : view.rows}
      extraData={colorScheme}
      renderItem={renderCommit}
      keyExtractor={(row) => row.id}
      contentContainerStyle={{ paddingBottom: spacing.lg + bottomInset }}
      ListHeaderComponent={
        expanded ? (
          <View style={styles.files}>
            <Pressable
              style={styles.retryButton}
              onPress={() => {
                setClipboardError(null)
                setExpanded(null)
              }}
              accessibilityRole="button"
            >
              <Text style={styles.retryText}>Back to commits</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setClipboardError(null)
                void clipboard
                  .writeText(expanded)
                  .catch(() => setClipboardError('Could not copy commit SHA.'))
              }}
            >
              <Text style={styles.retryText}>Copy SHA</Text>
            </Pressable>
            {connected && client && normalizePRHeadSha(expanded) ? (
              <Pressable
                accessibilityRole="link"
                onPress={() => {
                  setClipboardError(null)
                  void client
                    .sendRequest('git.remoteCommitUrl', {
                      worktree: `id:${worktreeId}`,
                      sha: expanded
                    })
                    .then((reply) => {
                      if (
                        !reply.ok ||
                        typeof reply.result !== 'string' ||
                        !/^https?:\/\//i.test(reply.result)
                      ) {
                        throw new Error('No web link is available for this commit.')
                      }
                      openMobilePrUrl(reply.result)
                    })
                    .catch(() => setClipboardError('No web link is available for this commit.'))
                }}
              >
                <Text style={styles.retryText}>Open commit on web</Text>
              </Pressable>
            ) : null}
            {clipboardError ? <Text style={styles.empty}>{clipboardError}</Text> : null}
          </View>
        ) : page?.branch && onPush ? (
          <Pressable
            style={styles.retryButton}
            onPress={onPush}
            disabled={!connected || busy}
            accessibilityRole="button"
          >
            <Text style={styles.retryText}>Push commits</Text>
          </Pressable>
        ) : null
      }
      ListFooterComponent={
        expanded ? null : (
          <View style={styles.files}>
            {pageError ? <Text style={styles.empty}>{pageError}</Text> : null}
            {page?.branch && page.hasMore ? (
              <Pressable
                style={styles.retryButton}
                onPress={() => void loadMore()}
                disabled={paging || !connected}
                accessibilityRole="button"
              >
                <Text style={styles.retryText}>{paging ? 'Loading…' : 'Load more commits'}</Text>
              </Pressable>
            ) : page?.branch ? (
              <>
                <Text style={styles.empty}>Branched from {page.branch.baseRef.name}</Text>
                {onUpdateBranch && page.branch.baseRef.category === 'remote branches' ? (
                  <Pressable
                    style={styles.retryButton}
                    onPress={() => onUpdateBranch(page.branch!.baseRef.name)}
                    disabled={!connected || busy}
                    accessibilityRole="button"
                  >
                    <Text style={styles.retryText}>Update branch</Text>
                  </Pressable>
                ) : null}
              </>
            ) : null}
          </View>
        )
      }
    />
  )
})

const styles = themedStyleSheet(() => ({
  state: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  stateText: { color: colors.textMuted, fontSize: typography.bodySize },
  retryButton: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.button,
    backgroundColor: colors.bgRaised
  },
  retryText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  commit: { borderBottomWidth: 1, borderBottomColor: colors.borderSubtle },
  commitHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2
  },
  commitHeaderPressed: { backgroundColor: colors.bgRaised },
  commitMain: { flex: 1, minWidth: 0 },
  commitSubject: { color: colors.textPrimary, fontSize: typography.bodySize },
  commitMeta: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    fontFamily: typography.monoFamily,
    marginTop: 2
  },
  files: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: 4 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  filePath: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontFamily: typography.monoFamily
  },
  fileStat: { fontSize: typography.metaSize, fontFamily: typography.monoFamily },
  add: { color: colors.gitDecorationAdded },
  del: { color: colors.gitDecorationDeleted },
  empty: { color: colors.textMuted, fontSize: typography.metaSize }
}))
