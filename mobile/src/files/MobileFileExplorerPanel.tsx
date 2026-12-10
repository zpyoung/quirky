import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  TextInput,
  View,
  type ListRenderItem
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, Plus, X } from 'lucide-react-native'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { useForceReconnect } from '../transport/host-client-hooks'
import { useWorkspaceClient } from '../transport/use-workspace-client'
import { connectionRetryAction } from '../transport/connection-retry-action'
import { getWorktreeLabel } from '../session/worktree-label'
import {
  MOBILE_FILE_MUTATION_RUNTIME_CAPABILITY,
  MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY
} from '../../../src/shared/files-runtime-capabilities'
import { STAGED_FILE_UPLOAD_RUNTIME_CAPABILITY } from '../../../src/shared/staged-file-save'
import { QUICK_OPEN_REMOTE_QUERY_MAX_CODE_UNITS } from '../../../src/shared/quick-open-path-search'
import { compareDirEntries } from '../../../src/shared/file-name-sort'
import {
  DIRECTORY_PAGE_SIZE,
  flattenDirectoryCache,
  getDirectoryCacheState,
  searchLoadedFiles,
  type DirectoryCache,
  type FileExplorerRow
} from './file-tree'
import type { RpcFailure } from '../transport/types'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  beginDirectoryLoad,
  createDirectoryLoadRevisions,
  isCurrentDirectoryLoad,
  resetDirectoryLoadRevisions,
  type DirectoryLoadRevisions
} from './directory-load-revisions'
import { isMobileMethodUnavailableError } from '../transport/mobile-method-unavailable'
import { directoryCacheFromFileList } from './file-list-fallback'
import { fileDirectoryRead, legacyFileListRead } from './mobile-file-explorer-operations'
import { fileExplorerStyles as styles } from './mobile-file-explorer-styles'
import { MobileFileExplorerRow } from './mobile-file-explorer-row'
import { navigateToMobileFilePreview } from './mobile-file-preview-navigation'
import { MobileLoadErrorState } from '../components/MobileLoadErrorState'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { useMobileWorkspaceFileSearch } from './use-mobile-workspace-file-search'
import {
  MobileFileExplorerActions,
  ROOT_FILE_ACTION_TARGET,
  type FileActionTarget
} from './MobileFileExplorerActions'

export function MobileFileExplorerPanel(props: {
  hostId: string
  worktreeId: string
  name?: string
  embedded?: boolean
  onRequestClose?: () => void
}) {
  useMobileColorScheme()
  const { hostId, worktreeId, name, embedded, onRequestClose } = props
  const router = useWorkspaceRouteHandoff()
  const { client, state: connState } = useWorkspaceClient(hostId)
  const forceReconnect = useForceReconnect()
  const scopeRef = useRef('')
  const scope = `${hostId}:${worktreeId}`
  scopeRef.current = scope
  const directoryLoadRevisionsRef = useRef<DirectoryLoadRevisions>(createDirectoryLoadRevisions())
  const pendingDirectoryRetriesRef = useRef<Set<string>>(new Set())
  const directoryCacheRef = useRef<DirectoryCache>({})
  const [directoryCache, setDirectoryCache] = useState<DirectoryCache>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [legacyListTruncated, setLegacyListTruncated] = useState(false)
  const [query, setQuery] = useState('')
  const [searchRevision, setSearchRevision] = useState(0)
  const [actionTarget, setActionTarget] = useState<FileActionTarget | null>()
  const [actionMessage, setActionMessage] = useState('')
  const connectedClient = connState === 'connected' ? client : null
  const gates = useOptionalHostProtocolGates()
  const capabilities =
    connectedClient && !gates?.statusPending ? gates?.hostCapabilities : undefined
  const canMutate = capabilities?.includes(MOBILE_FILE_MUTATION_RUNTIME_CAPABILITY) === true
  const needle = query.trim()
  const { names, matches } = useMobileWorkspaceFileSearch({
    client: connectedClient,
    worktreeId,
    query: needle,
    contents: capabilities?.includes(MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY) === true,
    refresh: searchRevision
  })
  const worktreeLabel = getWorktreeLabel(name, worktreeId)

  const loadDirectory = useCallback(
    async (relativePath: string, more = false) => {
      const previous = getDirectoryCacheState(directoryCacheRef.current, relativePath)
      const after = more ? previous?.entries.at(-1) : undefined
      if (more && (!after || !previous?.hasMore || previous.loading || connState !== 'connected')) {
        return
      }
      const scope = scopeRef.current
      const loadToken = beginDirectoryLoad(directoryLoadRevisionsRef.current, scope, relativePath)
      const rootLoad = relativePath === ''

      if (!client || connState !== 'connected') {
        const message =
          connState === 'connected' ? 'Connecting to desktop...' : 'Waiting for desktop...'
        if (rootLoad) {
          const hasLoadedRoot =
            (getDirectoryCacheState(directoryCacheRef.current, '')?.entries.length ?? 0) > 0
          setLoading(false)
          // Why: transient reconnects should not blank an already browsable tree.
          setError(hasLoadedRoot ? null : message)
        } else {
          setDirectoryCache((prev) => ({
            ...prev,
            [relativePath]: {
              ...getDirectoryCacheState(prev, relativePath),
              entries: getDirectoryCacheState(prev, relativePath)?.entries ?? [],
              error: message
            }
          }))
        }
        return
      }

      const hadLoadedRoot =
        rootLoad && (getDirectoryCacheState(directoryCacheRef.current, '')?.entries.length ?? 0) > 0
      if (rootLoad) {
        // Why: a reconnect refresh must not blank an already browsable tree —
        // the full-screen spinner unmounts the list and resets scroll.
        if (!hadLoadedRoot) {
          setLoading(true)
        }
        setError(null)
      }
      setDirectoryCache((prev) => ({
        ...prev,
        [relativePath]: {
          ...getDirectoryCacheState(prev, relativePath),
          entries: getDirectoryCacheState(prev, relativePath)?.entries ?? [],
          loading: true
        }
      }))

      try {
        const response = await fileDirectoryRead.request(client, {
          worktree: `id:${worktreeId}`,
          relativePath,
          limit: more
            ? DIRECTORY_PAGE_SIZE
            : Math.min(2000, Math.max(DIRECTORY_PAGE_SIZE, previous?.entries.length ?? 0)),
          ...(after ? { after: { name: after.name, isDirectory: after.isDirectory } } : {})
        })
        const directory = fileDirectoryRead.interpret(response)
        if (!directory.accepted) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this policy skips only a refusal, so an unaccepted reply is a failure envelope.
          const refusal = (response as RpcFailure).error
          // Why: desktops that predate the files.readDir mobile allowlist
          // entry still serve the capped files.list; fall back so the Files
          // tab keeps working until the desktop updates.
          if (
            rootLoad &&
            !more &&
            isMobileMethodUnavailableError(refusal?.code, refusal?.message)
          ) {
            const legacyReply = await legacyFileListRead.request(client, {
              worktree: `id:${worktreeId}`
            })
            const legacy = legacyFileListRead.interpret(legacyReply)
            if (legacy.accepted) {
              if (
                !isCurrentDirectoryLoad(
                  directoryLoadRevisionsRef.current,
                  scopeRef.current,
                  loadToken
                )
              ) {
                return
              }
              const legacyResult = legacy.value
              setDirectoryCache(directoryCacheFromFileList(legacyResult.files))
              // Why: the capped list silently omits files past the cap — keep
              // the legacy explorer's "Showing first 5000" note.
              setLegacyListTruncated(legacyResult.truncated)
              return
            }
            throw new Error(
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this policy skips only a refusal, so an unaccepted reply is a failure envelope.
              (legacyReply as RpcFailure).error?.message ||
                refusal?.message ||
                'Unable to load files'
            )
          }
          throw new Error(refusal?.message || 'Unable to load files')
        }
        if (
          !isCurrentDirectoryLoad(directoryLoadRevisionsRef.current, scopeRef.current, loadToken)
        ) {
          return
        }
        let { entries, total, hasMore } = directory.value
        if (more && previous && after) {
          if (!directory.value.whole) {
            const following = entries.filter((entry) => compareDirEntries(entry, after) > 0)
            entries = [...previous.entries, ...following]
            hasMore &&= following.length > 0
          }
        } else {
          const shown = previous?.entries.length ?? 0
          while (hasMore && entries.length < shown) {
            const cursor = entries.at(-1)
            if (!cursor) {
              break
            }
            const reply = fileDirectoryRead.interpret(
              await fileDirectoryRead.request(client, {
                worktree: `id:${worktreeId}`,
                relativePath,
                limit: Math.min(2000, shown - entries.length),
                after: { name: cursor.name, isDirectory: cursor.isDirectory }
              })
            )
            if (
              !isCurrentDirectoryLoad(
                directoryLoadRevisionsRef.current,
                scopeRef.current,
                loadToken
              )
            ) {
              return
            }
            if (!reply.accepted) {
              throw new Error('Unable to refresh the folder')
            }
            if (reply.value.whole) {
              entries = reply.value.entries
              total = reply.value.total
              hasMore = false
              break
            }
            const following = reply.value.entries.filter(
              (entry) => compareDirEntries(entry, cursor) > 0
            )
            entries.push(...following)
            total = reply.value.total
            hasMore = following.length > 0 && reply.value.hasMore
          }
        }
        if (rootLoad) {
          setLegacyListTruncated(false)
        }
        setDirectoryCache((prev) => ({
          ...prev,
          [relativePath]: { entries, total, hasMore }
        }))
      } catch (err) {
        if (
          !isCurrentDirectoryLoad(directoryLoadRevisionsRef.current, scopeRef.current, loadToken)
        ) {
          return
        }
        const message = err instanceof Error ? err.message : 'Unable to load files'
        if (rootLoad && !more) {
          // Why: a failed background refresh keeps the cached tree browsable;
          // only a cold load surfaces the full-screen error.
          setError(hadLoadedRoot ? null : message)
          setDirectoryCache((prev) => ({
            ...prev,
            [relativePath]: { ...previous, entries: previous?.entries ?? [], loading: false }
          }))
        } else {
          setDirectoryCache((prev) => ({
            ...prev,
            [relativePath]: {
              ...previous,
              loading: false,
              entries: getDirectoryCacheState(prev, relativePath)?.entries ?? [],
              error: message
            }
          }))
        }
      } finally {
        if (
          rootLoad &&
          isCurrentDirectoryLoad(directoryLoadRevisionsRef.current, scopeRef.current, loadToken)
        ) {
          setLoading(false)
        }
      }
    },
    [client, connState, worktreeId]
  )

  useEffect(() => {
    scopeRef.current = scope
    resetDirectoryLoadRevisions(directoryLoadRevisionsRef.current)
    pendingDirectoryRetriesRef.current.clear()
    directoryCacheRef.current = {}
    setDirectoryCache({})
    setExpanded(new Set())
    setLoading(true)
    setQuery('')
    setActionTarget(undefined)
    setActionMessage('')
    setError(null)
    setLegacyListTruncated(false)
  }, [scope])

  useEffect(() => {
    directoryCacheRef.current = directoryCache
  }, [directoryCache])

  useEffect(() => {
    void loadDirectory('')
  }, [hostId, loadDirectory])

  useEffect(() => {
    if (connState !== 'connected' || pendingDirectoryRetriesRef.current.size === 0) {
      return
    }
    const pending = [...pendingDirectoryRetriesRef.current]
    pendingDirectoryRetriesRef.current.clear()
    for (const relativePath of pending) {
      void loadDirectory(relativePath)
    }
  }, [connState, loadDirectory])

  const rows = useMemo<FileExplorerRow[]>(() => {
    if (!needle) {
      return flattenDirectoryCache(directoryCache, expanded)
    }
    if (!connectedClient) {
      return [
        { kind: 'search-status', id: 'offline', label: 'Offline · Searching loaded files only' },
        ...searchLoadedFiles(directoryCache, needle.toLowerCase())
      ]
    }
    const sections = [{ id: 'names', label: 'File names', result: names }]
    if (matches) {
      sections.push({ id: 'matches', label: 'In files', result: matches })
    }
    return sections.flatMap<FileExplorerRow>(({ id, label, result }) => [
      {
        kind: 'search-status',
        id,
        label: `${label}${result.error ? ` · ${result.error}` : result.loading ? ' · Searching…' : result.rows.length === 0 ? ' · No matches' : result.truncated ? ' · More matches available' : ''}`,
        loading: result.loading
      },
      ...result.rows
    ])
  }, [connectedClient, directoryCache, expanded, matches, names, needle])

  const toggleDirectory = useCallback(
    (relativePath: string) => {
      setExpanded((prev) => {
        const next = new Set(prev)
        if (next.has(relativePath)) {
          next.delete(relativePath)
        } else {
          next.add(relativePath)
        }
        return next
      })
      const state = getDirectoryCacheState(directoryCache, relativePath)
      if (!expanded.has(relativePath) && !state?.loading && (!state?.entries || state.error)) {
        void loadDirectory(relativePath)
      }
    },
    [directoryCache, expanded, loadDirectory]
  )

  const retryDirectory = useCallback(
    (relativePath: string) => {
      if (connState !== 'connected' && hostId) {
        // Still worth a tap on the page, where nothing re-dials: the queued read runs when the
        // shell's client reconnects on its own.
        pendingDirectoryRetriesRef.current.add(relativePath)
        void forceReconnect?.(hostId)
        return
      }
      void loadDirectory(relativePath)
    },
    [connState, forceReconnect, hostId, loadDirectory]
  )

  const previewFile = useCallback(
    (relativePath: string, displayName: string, at?: { line: number; column: number }) => {
      navigateToMobileFilePreview(
        router,
        {
          hostId,
          worktreeId,
          relativePath,
          name: displayName,
          ...(at ? { line: String(at.line), column: String(at.column) } : {}),
          worktreeName: name
        },
        { embedded, onRequestClose }
      )
    },
    [embedded, hostId, name, onRequestClose, router, worktreeId]
  )

  const renderItem: ListRenderItem<FileExplorerRow> = ({ item }) => {
    return (
      <MobileFileExplorerRow
        item={item}
        expanded={expanded}
        onPreviewFile={previewFile}
        onRetryDirectory={retryDirectory}
        onToggleDirectory={toggleDirectory}
        onMoreDirectory={(path) => void loadDirectory(path, true)}
        onActions={setActionTarget}
      />
    )
  }

  const headerBar = (
    <>
      <View style={styles.topBar}>
        {embedded ? (
          <Pressable
            style={({ pressed }) => [styles.backButton, pressed && styles.backButtonPressed]}
            onPress={() => onRequestClose?.()}
            hitSlop={8}
            accessibilityLabel="Close files"
          >
            <X size={20} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        ) : (
          <Pressable
            style={({ pressed }) => [styles.backButton, pressed && styles.backButtonPressed]}
            onPress={() => router.back()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Back to session"
          >
            <ChevronLeft size={22} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        )}
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={1}>
            Files
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {worktreeLabel}
            {legacyListTruncated ? ' - Showing first 5000' : ''}
          </Text>
        </View>
        {canMutate ? (
          <Pressable
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel="Add files"
            onPress={() => setActionTarget(ROOT_FILE_ACTION_TARGET)}
          >
            <Plus size={20} color={colors.textPrimary} />
          </Pressable>
        ) : null}
      </View>
      <View style={styles.searchBar}>
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          maxLength={QUICK_OPEN_REMOTE_QUERY_MAX_CODE_UNITS}
          placeholder="Search workspace files"
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="Find files"
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>
    </>
  )

  // Why: while disconnected, re-sending the request is useless — revive the parked transport
  // instead (issue #5049); loadDirectory re-runs via its effect once the new client connects.
  const rootRetry = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload: () => void loadDirectory('')
  })
  const body =
    !needle && loading ? (
      <View style={styles.state}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
      </View>
    ) : !needle && error ? (
      <MobileLoadErrorState message={error} onRetry={rootRetry} />
    ) : rows.length === 0 ? (
      <View style={styles.state}>
        <Text style={styles.emptyText}>No files found</Text>
      </View>
    ) : (
      <FlatList
        data={rows}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        style={styles.list}
      />
    )

  // Embedded: the dock column owns safe-area/layout, so render a plain View and
  // a non-inset header. Full-screen: keep the SafeAreaView top inset + chrome.
  return (
    <View style={styles.container}>
      {embedded ? (
        <View style={styles.header}>{headerBar}</View>
      ) : (
        <SafeAreaView style={styles.header} edges={['top']}>
          {headerBar}
        </SafeAreaView>
      )}
      {actionMessage ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss file message"
          onPress={() => setActionMessage('')}
        >
          <Text style={styles.inlineErrorText}>{actionMessage}</Text>
        </Pressable>
      ) : null}
      {body}
      {actionTarget !== undefined ? (
        <MobileFileExplorerActions
          key={scope}
          client={connectedClient}
          worktreeId={worktreeId}
          canMutate={canMutate}
          canUpload={capabilities?.includes(STAGED_FILE_UPLOAD_RUNTIME_CAPABILITY) === true}
          target={actionTarget}
          onClose={() => setActionTarget(null)}
          onChanged={(parent) => {
            setSearchRevision((revision) => revision + 1)
            void loadDirectory(parent)
          }}
          onMessage={setActionMessage}
        />
      ) : null}
    </View>
  )
}
