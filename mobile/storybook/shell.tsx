import { useEffect, useMemo, useState, type ContextType } from 'react'
import { ScrollView, View } from 'react-native'
import type { z } from 'zod'
import type { McpServerDetails } from '../../src/shared/mcp-servers/mcp-servers'
import type { mobilePanelCatalogSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { HostRouteNoticeBanner } from '../src/components/HostRouteNoticeBanner'
import { MobileMcpServerEditor } from '../src/host-screen/MobileMcpServerEditor'
import {
  BRIDGE_PROTOCOL_VERSION,
  readBridgeClientMessage,
  type BridgeHostMessage
} from '../src/mobile-web-shell/bridge/bridge-envelope'
import { createBridgeRpcClient } from '../src/mobile-web-shell/bridge/bridge-rpc-client'
import { LazyMobileHostToolSheet } from '../src/mobile-web-shell/LazyMobileHostToolSheet'
import { MobileHostToolModal } from '../src/mobile-web-shell/MobileHostToolModal'
import type { MobileWebShellSessionState } from '../src/mobile-web-shell/mobile-web-shell-session-contract'
import { PageRouteUnavailableScreen } from '../src/mobile-web-shell/PageRouteUnavailableScreen'
import { ShellStateScreen } from '../src/mobile-web-shell/ShellStateScreen'
import { SHELL_OPENING_LABEL, ShellPageCover } from '../src/mobile-web-shell/ShellWaitingFrame'
import { publishExternalLinkOpener } from '../src/platform/external-link.web'
import { RpcClientProvider } from '../src/transport/client-context.web'
import type { HostDisplaySource } from '../src/transport/use-host-display'
import Home from './home'
import { StoryRouteHandoffContext } from './shell-route-handoff'

type ShellState = Exclude<MobileWebShellSessionState, { kind: 'ready' }>

const host: HostDisplaySource = { id: 'storybook-shell', name: 'Studio Mac' }
const progress: ShellState = {
  kind: 'fetching',
  completedAssets: 8,
  totalAssets: 24,
  receivedBytes: 2_500_000,
  totalBytes: 8_000_000
}
const states: Readonly<Partial<Record<string, ShellState>>> = {
  checking: { kind: 'checking' },
  progress,
  opening: { kind: 'activating', source: 'download' },
  offline: { kind: 'offline' },
  'download-failed': { kind: 'failed', reason: 'download-failed', retriedOnce: false },
  'workspace-stopped': { kind: 'failed', reason: 'render-process-gone', retriedOnce: true },
  'workspace-could-not-open': { kind: 'failed', reason: 'document-load-failed', retriedOnce: true },
  'profile-unreadable': { kind: 'failed', reason: 'host-profile-unreadable', retriedOnce: true },
  'status-unreadable': { kind: 'failed', reason: 'status-unreadable', retriedOnce: false },
  'unsupported-webview': { kind: 'failed', reason: 'isolation-unavailable', retriedOnce: false },
  'update-mobile': {
    kind: 'wall',
    verdict: { kind: 'blocked', reason: 'bundle-shell-too-old', schemaVersion: 2 }
  },
  'update-desktop': { kind: 'wall', verdict: { kind: 'blocked', reason: 'bundle-unavailable' } },
  'refresh-workspace': {
    kind: 'wall',
    verdict: {
      kind: 'blocked',
      reason: 'bundle-incompatible',
      side: 'mobile',
      bundleRuntimeProtocolVersion: 1,
      requiredBundleRuntimeProtocolVersion: 2
    }
  },
  'route-unavailable': { kind: 'route-unavailable' }
}

function Recovery({ initial }: { initial: ShellState }) {
  const [state, setState] = useState(initial)
  const [backToHosts, setBackToHosts] = useState(false)
  const handoff = useMemo<ContextType<typeof StoryRouteHandoffContext>>(
    () => ({
      replace: (href) => {
        if (href === '/') {
          setBackToHosts(true)
        }
      }
    }),
    []
  )
  const [releaseLink, setReleaseLink] = useState<string | null>(null)
  const offersRelease = initial.kind === 'wall' && !backToHosts
  useEffect(() => {
    if (!offersRelease) {
      return
    }
    // Capture the shell's release-link intent without opening a tab or the device store.
    publishExternalLinkOpener((url) => {
      setReleaseLink(url)
      return true
    })
    return () => publishExternalLinkOpener(() => false)
  }, [offersRelease])

  if (backToHosts) {
    return <Home state="empty" />
  }
  return (
    <StoryRouteHandoffContext.Provider value={handoff}>
      <View style={{ flex: 1 }}>
        {releaseLink && (
          <HostRouteNoticeBanner
            message={`Release link: ${releaseLink}`}
            onDismiss={() => setReleaseLink(null)}
          />
        )}
        <ShellStateScreen
          hostId={initial.kind === 'route-unavailable' ? '' : host.id}
          host={host}
          state={state}
          onRetry={() =>
            setState(
              state.kind === 'failed' && state.reason === 'download-failed'
                ? progress
                : { kind: 'checking' }
            )
          }
        />
      </View>
    </StoryRouteHandoffContext.Provider>
  )
}

const panel = {
  pluginKey: 'studio.tools',
  panelId: 'system-explorer',
  slotId: 'studio',
  projectKey: 'storybook-project',
  resourceId: 'storybook-resource'
}
const catalog: z.input<typeof mobilePanelCatalogSchema> = [
  {
    pluginKey: panel.pluginKey,
    pluginName: 'Studio Tools',
    id: panel.panelId,
    title: 'System Explorer'
  }
]

function createToolClient(scenario: string) {
  const v = BRIDGE_PROTOCOL_VERSION
  let receive: ((message: string) => void) | undefined
  const deliver = (message: BridgeHostMessage) => receive?.(JSON.stringify(message))
  const client = createBridgeRpcClient({
    onMessage: (handler) => {
      receive = handler
      return () => {
        receive = undefined
      }
    },
    send: (json) => {
      const parsed = readBridgeClientMessage(json)
      if (!parsed.ok) {
        return
      }
      const frame = parsed.message
      if (frame.type === 'request') {
        if (frame.method === 'plugins.mobile.catalog') {
          const result = scenario === 'plugins-empty' ? [] : catalog
          queueMicrotask(() =>
            deliver({ v, type: 'reply', id: frame.id, payload: { id: frame.id, ok: true, result } })
          )
        } else if (frame.method === 'plugins.mobile.panelClose') {
          queueMicrotask(() =>
            deliver({
              v,
              type: 'reply',
              id: frame.id,
              payload: { id: frame.id, ok: true, result: { closed: true } }
            })
          )
        }
      } else if (frame.type === 'subscribe' && frame.method === 'plugins.mobile.panelOpen') {
        // The actual list and panel-closed affordances work without ever mounting a WebView.
        queueMicrotask(() =>
          deliver({ v, type: 'event', id: frame.id, seq: 1, payload: { type: 'closed' } })
        )
      }
    }
  })
  deliver({
    v,
    type: 'init',
    sessionId: host.id,
    buildId: 'storybook-host-tools',
    connection: {
      state: scenario.endsWith('offline') ? 'disconnected' : 'connected',
      reconnectAttempt: 0,
      lastConnectedAt: null,
      lastInboundAt: null,
      generation: 1
    },
    grants: { rpc: { maxPendingRequests: 8, maxSubscriptions: 8 }, native: [] }
  })
  return client
}

function HostTool({ scenario }: { scenario: string }) {
  const [client] = useState(() => createToolClient(scenario))
  const [open, setOpen] = useState(true)
  if (!open) {
    return null
  }
  return (
    <RpcClientProvider client={client}>
      <LazyMobileHostToolSheet
        hostId={host.id}
        tool={scenario === 'mcp-offline' ? 'mcp' : 'plugins'}
        panel={scenario === 'plugin-panel-closed' ? panel : undefined}
        dismiss={() => setOpen(false)}
      />
    </RpcClientProvider>
  )
}

const mcpDetails: McpServerDetails = {
  id: 'studio-docs',
  version: 'storybook-v1',
  server: {
    name: 'Studio Docs',
    transport: 'http',
    url: 'https://docs.example.invalid/mcp',
    headers: [{ key: 'Authorization', configured: true }]
  }
}

const populatedMcpDetails: McpServerDetails = {
  ...mcpDetails,
  server: { ...mcpDetails.server, name: 'studio-docs' }
}

function McpEditor({
  details = null,
  busy = false
}: {
  details?: McpServerDetails | null
  busy?: boolean
}) {
  const [result, setResult] = useState<string | null>(null)
  const [open, setOpen] = useState(true)
  return open ? (
    <MobileHostToolModal title="MCP servers" action="Close" onClose={() => setOpen(false)}>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 12 }}
        keyboardShouldPersistTaps="handled"
      >
        <MobileMcpServerEditor
          details={details}
          canSaveSecrets={details !== null}
          busy={busy}
          onCancel={() => setOpen(false)}
          onSave={({ name }) => {
            setResult(`Saved ${name} in this preview.`)
            setOpen(false)
          }}
        />
      </ScrollView>
    </MobileHostToolModal>
  ) : result ? (
    <HostRouteNoticeBanner message={result} onDismiss={() => setResult(null)} />
  ) : null
}

function WorkspaceServerUnreachable() {
  const [destination, setDestination] = useState<string | null>(null)
  const handoff = useMemo<ContextType<typeof StoryRouteHandoffContext>>(
    () => ({
      replace: (href) => {
        if (typeof href === 'string') {
          setDestination(href)
        }
      }
    }),
    []
  )
  return destination ? (
    <HostRouteNoticeBanner
      message={`Workspace route: ${destination}`}
      onDismiss={() => setDestination(null)}
    />
  ) : (
    <StoryRouteHandoffContext.Provider value={handoff}>
      <PageRouteUnavailableScreen
        hostId={host.id}
        message="Your phone can't reach this workspace's server through this desktop."
      />
    </StoryRouteHandoffContext.Provider>
  )
}

function CachedWorkspaceNotice() {
  const [visible, setVisible] = useState(true)
  return visible ? (
    <HostRouteNoticeBanner
      tone="failure"
      message="Couldn't download the latest app from this host. Showing the last version that worked."
      onDismiss={() => setVisible(false)}
    />
  ) : null
}

export default function ShellFixture({ state }: { state: string }) {
  switch (state) {
    case 'first-frame':
      return <ShellPageCover label={SHELL_OPENING_LABEL} visible />
    case 'cached-workspace':
      return <CachedWorkspaceNotice />
    case 'mcp-editor':
      return <McpEditor key={state} />
    case 'mcp-editor-populated':
      return <McpEditor key={state} details={populatedMcpDetails} />
    case 'mcp-editor-saving':
      return <McpEditor key={state} details={mcpDetails} busy />
    case 'workspace-server-unreachable':
      return <WorkspaceServerUnreachable />
    case 'mcp-offline':
    case 'plugins':
    case 'plugins-empty':
    case 'plugins-offline':
    case 'plugin-panel-closed':
      return <HostTool key={state} scenario={state} />
  }
  const initial = states[state]
  if (!initial) {
    throw new Error(`Unknown shell story: ${state}`)
  }
  return <Recovery key={state} initial={initial} />
}
