import { useCallback, useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { ChevronLeft, ChevronsUpDown } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../src/shared/execution-host'
import { ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../src/shared/issues/issue-attachments'
import { MOBILE_ISSUES_RUNTIME_CAPABILITY } from '../../../src/shared/mobile-runtime-capabilities'
import { useHostProtocolGates } from '../components/host-protocol-gates-context'
import { LoadingSpinner } from '../components/LoadingSpinner'
import { MobileLoadErrorState } from '../components/MobileLoadErrorState'
import { PickerModal, type PickerOption } from '../components/PickerModal'
import { hostRepoCatalogRead } from '../host-screen/host-screen-operations'
import { useRouteHandoff } from '../navigation/route-handoff'
import { firstParam } from '../navigation/route-param-reader'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { relaysToServers } from '../transport/execution-host-scoped-rpc-client'
import { useHostClient } from '../transport/host-client-hooks'
import type { RpcClient } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import { useWorkspaceServer } from '../transport/workspace-server'
import { MobileIssueProject } from './MobileIssueProject'
import { mobileIssueFolders, mobileIssueProjects } from './mobile-issues-operations'
import { issueStyles as styles } from './mobile-issues-styles'
import { useMobileIssuesQuery } from './use-mobile-issues-query'

const THIS_HOST = 'local'

export function MobileIssuesScreen() {
  useMobileColorScheme()
  const { hostId } = useLocalSearchParams<{ hostId?: string | string[] }>()
  const router = useRouteHandoff()
  const gates = useHostProtocolGates()
  const { client, state } = useHostClient(firstParam(hostId))
  const [host, setHost] = useState(THIS_HOST)
  const [pickingHost, setPickingHost] = useState(false)
  const reachable = client && relaysToServers(client, gates.hostCapabilities)
  const { server } = useWorkspaceServer({
    client,
    connState: state,
    desktopCapabilities: gates.hostCapabilities,
    executionHost: host === THIS_HOST ? undefined : (normalizeExecutionHostId(host) ?? undefined)
  })
  const readServers = useCallback(async (): Promise<PickerOption[]> => {
    if (!client || !reachable || state !== 'connected') {
      return []
    }
    const reply = hostRepoCatalogRead.interpret(await hostRepoCatalogRead.request(client))
    if (!reply.accepted) {
      throw new Error('Could not load the projects on connected servers.')
    }
    const servers = new Map<string, PickerOption>()
    for (const repo of reply.value) {
      const repoHost = getRepoExecutionHostId(repo)
      if (repoHost.startsWith('runtime:') && !servers.has(repoHost)) {
        servers.set(repoHost, {
          value: repoHost,
          label: `Server · ${repo.displayName}`,
          subtitle: repoHost.slice('runtime:'.length)
        })
      }
    }
    return [...servers.values()]
  }, [client, reachable, state])
  const options = useMobileIssuesQuery(readServers)
  const activeClient = server ? server.client : client
  const activeGates = server?.gates ?? gates
  const supported = activeGates.hostCapabilities.includes(MOBILE_ISSUES_RUNTIME_CAPABILITY)
  const serverName =
    options.value?.find((option) => option.value === host)?.label ?? 'Connected server'

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Pressable
          style={styles.iconButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ChevronLeft size={22} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.heading} accessibilityRole="header">
          Quirky Issues
        </Text>
        {options.value?.length || host !== THIS_HOST ? (
          <Pressable
            style={styles.button}
            onPress={() => setPickingHost(true)}
            accessibilityRole="button"
            accessibilityLabel="Choose Issues host"
          >
            <Text numberOfLines={1} style={styles.buttonText}>
              {host === THIS_HOST ? 'This host' : serverName}
            </Text>
            <ChevronsUpDown size={16} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>
      {options.error ? (
        <Text style={styles.error} onPress={options.retry}>
          {options.error} Tap to retry.
        </Text>
      ) : null}
      {activeClient && supported ? (
        <MobileIssueScopePicker
          key={host}
          client={activeClient}
          relayed={server !== null}
          connected={state === 'connected'}
          supportsAttachments={activeGates.hostCapabilities.includes(
            ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY
          )}
        />
      ) : activeGates.statusPending ? (
        <LoadingSpinner size={22} color={colors.textMuted} />
      ) : state !== 'connected' || !activeClient || !activeGates.statusReadable ? (
        <MobileLoadErrorState message="Could not reach this Issues host." />
      ) : (
        <MobileLoadErrorState message="Update this host to use Quirky Issues on mobile." />
      )}
      <PickerModal
        visible={pickingHost}
        title="Issues host"
        options={[{ value: THIS_HOST, label: 'This host' }, ...(options.value ?? [])]}
        selected={host}
        onSelect={setHost}
        onClose={() => setPickingHost(false)}
      />
    </View>
  )
}

function MobileIssueScopePicker({
  client,
  relayed,
  connected,
  supportsAttachments
}: {
  client: RpcClient
  relayed: boolean
  connected: boolean
  supportsAttachments: boolean
}) {
  const [selection, setSelection] = useState('')
  const [open, setOpen] = useState(false)
  const read = useCallback(async () => {
    const [projects, folders] = await Promise.all([
      runRpcOperation(client, mobileIssueProjects),
      runRpcOperation(client, mobileIssueFolders)
    ])
    return [...projects, ...folders].sort((a, b) => a.label.localeCompare(b.label))
  }, [client])
  const { value: targets, error, retry } = useMobileIssuesQuery(read)
  if (error) {
    return <MobileLoadErrorState message={error} onRetry={retry} />
  }
  if (!targets) {
    return <LoadingSpinner size={22} color={colors.textMuted} />
  }
  const selected = targets.find((target) => target.value === selection) ?? targets[0]
  if (!selected) {
    return (
      <Text style={styles.empty}>
        Add a project or folder workspace to this host to use Issues.
      </Text>
    )
  }
  return (
    <View style={styles.fill}>
      <Pressable
        style={styles.scopeButton}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Choose project. Current scope: ${selected.label}`}
      >
        <Text style={styles.title}>{selected.label}</Text>
        <ChevronsUpDown size={16} color={colors.textSecondary} />
      </Pressable>
      {!connected ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          Disconnected from this host. Reconnect to change issues.
        </Text>
      ) : null}
      <MobileIssueProject
        key={selected.value}
        client={client}
        project={selected.value}
        relayed={relayed}
        connected={connected}
        supportsAttachments={supportsAttachments}
      />
      <PickerModal
        visible={open}
        title="Issues project or folder"
        options={targets}
        selected={selected.value}
        onSelect={setSelection}
        onClose={() => setOpen(false)}
      />
    </View>
  )
}
