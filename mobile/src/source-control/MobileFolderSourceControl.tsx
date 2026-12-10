import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { z } from 'zod'
import { useWorkspaceClient } from '../transport/use-workspace-client'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { useForceReconnect } from '../transport/host-client-hooks'
import { connectionRetryAction } from '../transport/connection-retry-action'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { colors } from '../theme/mobile-theme'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { gitStatusHostPayloadSchema } from './git-status-reply-schema'
import { reviewGitDiffSchema } from '../session/diff-review-reply-schema'
import { MobileSourceControlHeader } from './MobileSourceControlHeader'
import { styles } from './mobile-source-control-styles'
import {
  MOBILE_GIT_STATUS_LABELS,
  readMobileGitStatusReadError,
  type MobileGitStatusEntry
} from './mobile-git-status'
import type { GitScmRead } from '../../../src/shared/git-graph-types'
import type { MobileSourceControlPanelProps } from './MobileSourceControlPanel'
import { MobileFolderDiff } from './MobileFolderDiff'

const repositories = z.object({ kind: z.literal('repositories'), paths: z.array(z.string()) })
const statusReply = z.object({ kind: z.literal('status'), status: gitStatusHostPayloadSchema })
const diffReply = z.object({ kind: z.literal('file-diff'), diff: reviewGitDiffSchema })
type FolderScmResult = z.output<typeof repositories | typeof statusReply | typeof diffReply>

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
  const retry = connectionRetryAction({
    hostId,
    needsReconnect: state !== 'connected',
    forceReconnect,
    reload: refresh
  })
  const requestError = result?.request === request ? result.error : undefined
  const response = result?.request === request ? result.value : undefined

  useEffect(() => {
    if (!client || state !== 'connected') {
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
    void client
      .sendRequest('git.scm', {
        target: {
          folderWorkspaceId: worktreeId.slice('folder:'.length),
          ...(repositoryPath ? { repositoryPath } : {})
        },
        command
      })
      .then((reply) => {
        if (!reply.ok) {
          const message =
            reply.error?.code === 'method_not_found' || reply.error?.code === 'forbidden'
              ? 'Update the workspace host to see repositories in this folder.'
              : (reply.error?.message ?? 'Unable to load source control.')
          throw new Error(message)
        }
        const value = entry
          ? diffReply.parse(reply.result)
          : repositoryPath
            ? statusReply.parse(reply.result)
            : repositories.parse(reply.result)
        if (active) {
          setResult({ request, value })
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setResult({
            request,
            value: undefined,
            error: error instanceof Error ? error.message : 'Unable to load source control.'
          })
        }
      })
    return () => {
      active = false
    }
  }, [client, entry, repositoryPath, request, state, worktreeId])

  const back = () => {
    if (entry) {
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
  const header = (
    <MobileSourceControlHeader
      embedded={embedded ?? false}
      worktreeLabel={entry?.path ?? name ?? 'Source Control'}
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
      {requestError || statusError || (state !== 'connected' && response === undefined) ? (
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
          ListEmptyComponent={<Text style={styles.stateText}>No local changes</Text>}
          renderItem={({ item }) => (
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
