import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useWorkspaceClient } from '../transport/use-workspace-client'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { useForceReconnect } from '../transport/host-client-hooks'
import { connectionRetryAction } from '../transport/connection-retry-action'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { colors } from '../theme/mobile-theme'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import {
  MOBILE_FOLDER_SCM_RUNTIME_CAPABILITY,
  MOBILE_GRAPH_RUNTIME_CAPABILITY
} from '../../../src/shared/source-control-runtime-capabilities'
import { useMobileFolderScm } from './use-mobile-folder-scm'
import { MobileFolderRepositoryControls } from './MobileFolderRepositoryControls'
import { MobileConflictFileActions } from './MobilePausedConflictActions'
import { MobileResolveGitConflictButton } from './MobileResolveGitConflictButton'
import { mobileScmRead, type MobileScmResult } from './mobile-scm-operations'
import { MobileGitGraph } from './MobileGitGraph'
import { MobileSourceControlHeader } from './MobileSourceControlHeader'
import { styles } from './mobile-source-control-styles'
import {
  MOBILE_GIT_STATUS_LABELS,
  isMobileGitStageableEntry,
  readMobileGitStatusReadError,
  type MobileGitStatusEntry
} from './mobile-git-status'
import type { GitScmRead } from '../../../src/shared/git-graph-types'
import type { MobileSourceControlPanelProps } from './MobileSourceControlPanel'
import { MobileFolderDiff } from './MobileFolderDiff'

type FolderScmResult = Extract<MobileScmResult, { kind: 'repositories' | 'status' | 'file-diff' }>

export function MobileFolderSourceControl({
  hostId,
  worktreeId,
  name,
  embedded,
  onRequestClose
}: MobileSourceControlPanelProps) {
  useMobileColorScheme()
  const router = useWorkspaceRouteHandoff()
  const { client, state } = useWorkspaceClient(hostId)
  const executionHost = useWorkspaceExecutionHost()
  const forceReconnect = useForceReconnect()
  const [repositoryPath, selectRepository] = useState<string | null>(null)
  const [entry, selectEntry] = useState<MobileGitStatusEntry | null>(null)
  const [showGraph, setShowGraph] = useState(false)
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<{
    request: string
    value?: FolderScmResult
    error?: string
  } | null>(null)
  const request = JSON.stringify([
    hostId,
    executionHost,
    worktreeId,
    repositoryPath,
    entry?.path,
    entry?.area,
    reload
  ])
  const refresh = useCallback(() => setReload((value) => value + 1), [])
  const folderWorkspaceId = worktreeId.slice('folder:'.length)
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const writesSupported = capabilities?.includes(MOBILE_FOLDER_SCM_RUNTIME_CAPABILITY) === true
  const graphSupported = capabilities?.includes(MOBILE_GRAPH_RUNTIME_CAPABILITY) === true
  const mutations = useMobileFolderScm({
    client,
    folderWorkspaceId,
    repositoryPath,
    enabled: writesSupported && state === 'connected' && !entry && !showGraph,
    reload,
    refresh
  })
  const retry = connectionRetryAction({
    hostId,
    needsReconnect: state !== 'connected',
    forceReconnect,
    reload: refresh
  })
  const requestError = result?.request === request ? result.error : undefined
  const response = result?.request === request ? result.value : undefined

  useEffect(() => {
    if (!client || state !== 'connected' || showGraph) {
      return
    }
    let active = true
    const command: GitScmRead = entry
      ? {
          kind: 'file-diff',
          filePath: entry.path,
          oldPath: entry.oldPath,
          staged: entry.area === 'staged'
        }
      : { kind: repositoryPath ? 'status' : 'repositories' }
    void mobileScmRead
      .request(client, {
        target: {
          folderWorkspaceId,
          ...(repositoryPath ? { repositoryPath } : {})
        },
        command
      })
      .then((reply) => {
        const value = mobileScmRead.interpret(reply)
        if (
          value.kind !== 'repositories' &&
          value.kind !== 'status' &&
          value.kind !== 'file-diff'
        ) {
          throw new Error('Unexpected Source Control reply.')
        }
        if (active) {
          setResult({ request, value })
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setResult({
            request,
            value: undefined,
            error:
              error &&
              typeof error === 'object' &&
              'code' in error &&
              (error.code === 'method_not_found' || error.code === 'forbidden')
                ? 'Update the workspace host to see repositories in this folder.'
                : error instanceof Error
                  ? error.message
                  : 'Unable to load source control.'
          })
        }
      })
    return () => {
      active = false
    }
  }, [client, entry, folderWorkspaceId, repositoryPath, request, showGraph, state])

  const back = () => {
    if (showGraph) {
      setShowGraph(false)
    } else if (entry) {
      selectEntry(null)
    } else if (repositoryPath) {
      selectRepository(null)
    } else if (embedded && onRequestClose) {
      onRequestClose()
    } else {
      router.back()
    }
  }
  const repoResult = response?.kind === 'repositories' ? response : undefined
  const statusResult = response?.kind === 'status' ? response.status : undefined
  const fileResult = response?.kind === 'file-diff' ? response.diff : undefined
  const statusError = readMobileGitStatusReadError(statusResult)
  const operation = mutations.metadata?.operation ?? null
  const indexAvailable =
    mutations.metadata &&
    !operation &&
    !(statusResult?.conflictOperation && statusResult.conflictOperation !== 'unknown') &&
    !statusResult?.entries.some((item) => item.conflictStatus === 'unresolved')
  const header = (
    <MobileSourceControlHeader
      embedded={embedded ?? false}
      worktreeLabel={
        showGraph ? 'Git Graph' : (entry?.path ?? repositoryPath ?? name ?? 'Source Control')
      }
      ioBusy={false}
      onBack={back}
      onClose={back}
      onRefresh={refresh}
    />
  )
  return (
    <View style={styles.container}>
      {embedded ? (
        <View style={styles.header}>{header}</View>
      ) : (
        <SafeAreaView style={styles.header} edges={['top']}>
          {header}
        </SafeAreaView>
      )}
      {showGraph && repositoryPath && graphSupported ? (
        <MobileGitGraph
          client={state === 'connected' ? client : null}
          target={{ folderWorkspaceId, repositoryPath }}
          reload={reload}
          onBack={() => setShowGraph(false)}
        />
      ) : requestError || statusError || (state !== 'connected' && response === undefined) ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>
            {requestError ?? statusError ?? 'Waiting for the workspace host…'}
          </Text>
          {retry ? (
            <Pressable style={styles.retryButton} onPress={retry}>
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          ) : null}
        </View>
      ) : repoResult ? (
        <FlatList
          data={repoResult.paths}
          keyExtractor={(path) => path}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <Text style={styles.stateText}>No Git repositories in this folder workspace.</Text>
          }
          renderItem={({ item }) => (
            <Pressable
              style={styles.fileRow}
              accessibilityRole="button"
              onPress={() => selectRepository(item)}
            >
              <Text style={styles.filePath}>{item}</Text>
            </Pressable>
          )}
        />
      ) : statusResult ? (
        <FlatList
          data={statusResult.entries}
          keyExtractor={(item) => `${item.area}\0${item.path}`}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            <>
              <MobileFolderRepositoryControls
                key={repositoryPath}
                status={statusResult}
                supported={writesSupported}
                {...mutations}
                openGraph={graphSupported ? () => setShowGraph(true) : undefined}
              />
              {repositoryPath && writesSupported ? (
                <MobileResolveGitConflictButton
                  key={`ai:${repositoryPath}`}
                  client={client}
                  connState={state}
                  worktreeId={worktreeId}
                  repositoryPath={repositoryPath}
                  status={statusResult}
                  disabled={mutations.busy}
                />
              ) : null}
            </>
          }
          ListEmptyComponent={<Text style={styles.stateText}>No local changes</Text>}
          renderItem={({ item }) => (
            <View>
              <Pressable
                style={styles.fileRow}
                accessibilityRole="button"
                disabled={item.conflictStatus === 'unresolved'}
                onPress={() => selectEntry(item)}
              >
                <Text style={styles.filePath}>
                  {MOBILE_GIT_STATUS_LABELS[item.status]} {item.path}
                </Text>
                <Text style={styles.fileMeta}>
                  {item.conflictStatus === 'unresolved' ? 'Unresolved' : item.area}
                </Text>
              </Pressable>
              {writesSupported && mutations.metadata && item.conflictStatus === 'unresolved' ? (
                <MobileConflictFileActions
                  entry={item}
                  disabled={mutations.busy || state !== 'connected'}
                  readReceipt={async () => operation}
                  run={(request) =>
                    'path' in request
                      ? mutations.run({
                          kind: 'paused-operation',
                          request: {
                            ...request,
                            operation:
                              request.operation === undefined ? operation : request.operation
                          }
                        })
                      : Promise.resolve(false)
                  }
                />
              ) : indexAvailable && (isMobileGitStageableEntry(item) || item.area === 'staged') ? (
                <View style={styles.rowActions}>
                  <Pressable
                    style={styles.bulkButton}
                    accessibilityRole="button"
                    disabled={mutations.busy || state !== 'connected'}
                    onPress={() =>
                      void mutations.run({
                        kind: item.area === 'staged' ? 'unstage' : 'stage',
                        filePath: item.path
                      })
                    }
                  >
                    <Text style={styles.bulkButtonText}>
                      {item.area === 'staged' ? 'Unstage' : 'Stage'}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )}
        />
      ) : fileResult && entry ? (
        <MobileFolderDiff key={request} diff={fileResult} path={entry.path} />
      ) : (
        <View style={styles.state}>
          <ActivityIndicator color={colors.textSecondary} />
        </View>
      )}
    </View>
  )
}
