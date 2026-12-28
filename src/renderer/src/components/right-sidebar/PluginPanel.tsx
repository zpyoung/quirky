import React, { useEffect, useMemo, useRef, useState } from 'react'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-manifest'
import {
  PANEL_HIDDEN_TOPIC,
  PANEL_PING_TYPE,
  PANEL_PUSH_TYPE,
  PANEL_SHOWN_TOPIC,
  PLUGIN_PANEL_FRAME_NAME_PREFIX
} from '../../../../shared/plugins/plugin-panel-bridge'
import {
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_LANGUAGE_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../../../shared/plugins/plugin-panel-shell'
import {
  callPanelActionViaPreload,
  createPanelBridgeMessageHandler,
  createPanelPushSender
} from './plugin-panel-bridge-host'
import { capturePanelView, type PanelView } from './plugin-panel-view'
import type { PluginPanelDialogFrame } from '@/store/plugin-panel-dialog'
import { attachPanelNavigation } from '@/lib/plugin-panel-navigation'
import { panelAgentSessions, panelCaptures } from '@/lib/plugin-capture-offer'
import { createPanelWatchdog } from './plugin-panel-watchdog'
import { buildPanelDesignTokenCss, currentPanelColorScheme } from './plugin-panel-design-token-css'
import { usePluginPanelThemeRevision } from './use-plugin-panel-theme-revision'
import { usePluginPanels, usePluginPanelsStore } from '@/store/plugin-panels'
import type { ActivePluginPanel } from '@/store/plugin-panels'
import type { PluginsApi } from '../../../../preload/api/plugin-host-api'
import { normalizeSupportedUiLocale } from '../../../../shared/ui-locale'
import { i18n, translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import type { ExecutionHostId } from '../../../../shared/execution-host'

type PluginPanelProps = {
  tabKey: string
  tabId?: string
  dialog?: PluginPanelDialogFrame
}

export type PluginPanelClient = Pick<
  PluginsApi,
  'readPanelEntry' | 'panelAction' | 'onChanged' | 'onPanelPush' | 'openLink'
> & { executionHostId?: ExecutionHostId }

type PluginPanelEntryState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'unresponsive' }
  | { status: 'ready'; shellHtml: string; documentRevision: number }

function PluginPanelMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

/** Fills the shell placeholders main cannot know (language, theme class and token
 *  values). First-occurrence replace: the prelude parses before any plugin
 *  content, so a plugin echoing the placeholder string is inert. */
function fillPanelShell(html: string, language: string): string {
  return html
    .replace(PANEL_SHELL_LANGUAGE_PLACEHOLDER, normalizeSupportedUiLocale(language))
    .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, currentPanelColorScheme())
    .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, buildPanelDesignTokenCss())
}

export function PluginPanelSurface({
  tabKey,
  tabId,
  dialog,
  panel,
  client
}: PluginPanelProps & {
  panel: ActivePluginPanel | null
  client: PluginPanelClient | undefined
}): React.JSX.Element {
  const setPanelHealth = usePluginPanelsStore((state) => state.setPanelHealth)
  const fetchStatus = usePluginPanelsStore((state) => state.fetchStatus)
  const [entryState, setEntryState] = useState<PluginPanelEntryState>({ status: 'loading' })
  const [documentGeneration, setDocumentGeneration] = useState<string>()
  const [sessionToken, setSessionToken] = useState<string | null>(null)
  const [loadedFrameKey, setLoadedFrameKey] = useState<string | null>(null)
  // Keep the document stable while editing. Reopening the panel picks up language changes.
  const [language] = useState(() => i18n.language)
  const [reloads, setReloads] = useState(0)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const pendingView = useRef<PanelView | null>(null)
  const lastSession = useRef<string | null>(null)
  const themeRevision = usePluginPanelThemeRevision()
  const onClose = dialog?.onClose
  const captureId = dialog?.captureId
  const viewScope = useRef<string | undefined>(undefined)
  const [draft] = useState(() => dialog?.draft)

  const pluginKey = panel?.pluginKey ?? null
  const panelId = panel?.id ?? null
  const panelShell = entryState.status === 'ready' ? entryState.shellHtml : null
  const panelDocument = panelShell ? fillPanelShell(panelShell, language) : null
  // Why: the shell bakes Quirky's color scheme + design tokens into srcdoc, so the
  // frame must be rebuilt when the app theme changes, not only when the document does.
  const panelFrameKey =
    entryState.status === 'ready'
      ? `${tabKey}:${entryState.documentRevision}:${themeRevision}`
      : null
  const watchdog = useMemo(
    () =>
      createPanelWatchdog({
        isPanelVisible: () =>
          iframeRef.current?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ??
          false,
        sendPing: (pingId) =>
          iframeRef.current?.contentWindow?.postMessage({ type: PANEL_PING_TYPE, pingId }, '*'),
        onUnresponsive: () => {
          setPanelHealth(tabKey, 'error')
          setEntryState({ status: 'unresponsive' })
        }
      }),
    [setPanelHealth, tabKey]
  )

  useEffect(() => {
    if (!sessionToken || !panelDocument) {
      return
    }
    let active = true
    const handler = createPanelBridgeMessageHandler({
      sessionToken,
      getPanelWindow: () => iframeRef.current?.contentWindow ?? null,
      callPanelAction: (call) => (client?.panelAction ?? callPanelActionViaPreload)(call),
      openLink: client?.openLink,
      isActive: () => active,
      onPong: (pingId) => watchdog.handlePong(pingId),
      onClose,
      // Only this Mac holds a capture, so a paired host's panel has nowhere to offer one.
      captures:
        pluginKey && client === window.api?.plugins
          ? panelCaptures(pluginKey, sessionToken)
          : undefined,
      // Only this Mac can open a session in its own window.
      agentSessions:
        pluginKey && client === window.api?.plugins
          ? panelAgentSessions(pluginKey, sessionToken)
          : undefined
    })
    window.addEventListener('message', handler)
    const pushSender = createPanelPushSender({
      getPanelWindow: () => iframeRef.current?.contentWindow ?? null,
      isActive: () => active
    })
    if (pluginKey && lastSession.current && lastSession.current !== sessionToken) {
      pushSender.push({ pluginKey, kind: 'publish', topic: 'quirky.resync', data: null })
    }
    lastSession.current = sessionToken
    const unsubscribePush = client?.onPanelPush?.((push) => {
      if (push.pluginKey === pluginKey) {
        pushSender.push(push)
      }
    })
    return () => {
      active = false
      window.removeEventListener('message', handler)
      unsubscribePush?.()
      pushSender.dispose()
    }
  }, [client, onClose, panelDocument, pluginKey, sessionToken, watchdog])

  useEffect(() => {
    const frame = iframeRef.current
    if (
      !tabId ||
      !documentGeneration ||
      !frame ||
      !panelFrameKey ||
      loadedFrameKey !== panelFrameKey
    ) {
      return
    }
    return attachPanelNavigation({ tabId, generation: documentGeneration }, (command) => {
      if (frame === iframeRef.current) {
        frame.contentWindow?.postMessage(
          {
            type: PANEL_PUSH_TYPE,
            pushes: [
              typeof command === 'string'
                ? { kind: 'panel-command', command }
                : 'command' in command
                  ? { kind: 'panel-command', ...command }
                  : { kind: 'panel-slot', ...command }
            ]
          },
          '*'
        )
      }
    })
  }, [tabId, documentGeneration, loadedFrameKey, panelFrameKey])

  // Again for each new document, such as after a theme change, or the review would show the list.
  useEffect(() => {
    if (captureId && panelFrameKey && loadedFrameKey === panelFrameKey) {
      iframeRef.current?.contentWindow?.postMessage(
        { type: PANEL_PUSH_TYPE, pushes: [{ kind: 'capture-review', captureId }] },
        '*'
      )
    }
  }, [captureId, loadedFrameKey, panelFrameKey])

  useEffect(() => {
    if (!panelFrameKey || loadedFrameKey !== panelFrameKey) {
      return
    }
    const frame = iframeRef.current
    if (!frame) {
      return
    }
    const tell = (topic: string) =>
      frame.contentWindow?.postMessage(
        { type: PANEL_PUSH_TYPE, pushes: [{ kind: 'publish', topic, data: null }] },
        '*'
      )
    let hidden = false
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          watchdog.start()
          if (hidden) {
            tell(PANEL_SHOWN_TOPIC)
          }
          hidden = false
        } else {
          watchdog.stop()
          if (!hidden) {
            tell(PANEL_HIDDEN_TOPIC)
          }
          hidden = true
        }
      }
    })
    observer.observe(frame)
    // the srcdoc prelude must install its pong listener before the first ping
    watchdog.start()
    return () => {
      observer.disconnect()
      watchdog.stop()
    }
  }, [loadedFrameKey, panelFrameKey, watchdog])

  useEffect(() => {
    if (!pluginKey || !panelId) {
      return
    }
    let cancelled = false
    let currentHtml: string | null = null
    let scope: string | undefined
    pendingView.current = null
    let documentRevision = 0
    setLoadedFrameKey(null)
    setEntryState({ status: 'loading' })
    setSessionToken(null)
    if (!client) {
      setPanelHealth(tabKey, 'error')
      setEntryState({ status: 'error' })
      return
    }
    let loadGeneration = 0
    const load = (): void => {
      const generation = ++loadGeneration
      client
        .readPanelEntry({ pluginKey, panelId })
        .then(async (entry) => {
          if (cancelled || generation !== loadGeneration) {
            return
          }
          if (!entry) {
            currentHtml = null
            setSessionToken(null)
            setPanelHealth(tabKey, 'error')
            setEntryState({ status: 'error' })
            return
          }
          const replace = entry.html !== currentHtml || entry.viewScope !== scope
          const frame = iframeRef.current?.contentWindow
          if (replace) {
            let view =
              frame && currentHtml && scope && entry.viewScope === scope
                ? await capturePanelView(frame)
                : null
            if (!currentHtml && draft && draft.viewScope === entry.viewScope) {
              view = draft.view
            }
            if (cancelled || generation !== loadGeneration) {
              return
            }
            pendingView.current = view
          }
          // Session rotation rebinds authority without replacing an unchanged
          // document or restarting its watchdog.
          setDocumentGeneration(entry.generation)
          setSessionToken(entry.sessionToken)
          setPanelHealth(tabKey, 'healthy')
          if (replace) {
            scope = entry.viewScope
            viewScope.current = entry.viewScope
            currentHtml = entry.html
            documentRevision += 1
            setPanelHealth(tabKey, 'healthy')
            setEntryState({
              status: 'ready',
              shellHtml: entry.html,
              documentRevision
            })
          }
        })
        .catch(() => {
          if (!cancelled && generation === loadGeneration) {
            currentHtml = null
            setSessionToken(null)
            setPanelHealth(tabKey, 'error')
            setEntryState({ status: 'error' })
          }
        })
    }
    load()
    const unsubscribe = client.onChanged?.(load)
    return () => {
      cancelled = true
      loadGeneration += 1
      unsubscribe?.()
    }
  }, [client, draft, panelId, pluginKey, reloads, setPanelHealth, tabKey])

  useEffect(() => {
    if (!dialog) {
      return
    }
    dialog.capture.current = async () => {
      const frame = iframeRef.current?.contentWindow
      if (!frame || !panelFrameKey || loadedFrameKey !== panelFrameKey) {
        return undefined
      }
      const scope = viewScope.current
      const view = scope ? await capturePanelView(frame) : null
      return scope && view ? { viewScope: scope, view } : null
    }
  }, [dialog, loadedFrameKey, panelFrameKey])

  // Persisted plugin tabs can outlive their plugin (uninstalled/disabled);
  // render a graceful empty state instead of a broken frame.
  if (!panel) {
    return (
      <PluginPanelMessage>
        {fetchStatus === 'error' ? (
          <p role="status">
            {translate(
              'appRail.pluginCatalogLoadFailed',
              'Plugins could not be loaded. Quirky is trying again.'
            )}
          </p>
        ) : (
          translate(
            'auto.components.right.sidebar.PluginPanel.unavailable',
            'This plugin panel is no longer available.'
          )
        )}
      </PluginPanelMessage>
    )
  }

  if (entryState.status === 'loading') {
    return (
      <PluginPanelMessage>
        {translate('auto.components.right.sidebar.PluginPanel.loading', 'Loading plugin panel...')}
      </PluginPanelMessage>
    )
  }

  if (entryState.status === 'unresponsive' || entryState.status === 'error') {
    return (
      <PluginPanelMessage>
        <p role="alert">
          {entryState.status === 'unresponsive'
            ? translate(
                'auto.components.right.sidebar.PluginPanel.unresponsive',
                'This plugin panel stopped responding and was suspended.'
              )
            : translate(
                'auto.components.right.sidebar.PluginPanel.loadFailed',
                'The plugin panel could not be loaded.'
              )}
        </p>
        <Button variant="outline" size="xs" onClick={() => setReloads((value) => value + 1)}>
          {translate('appRail.reloadPanel', 'Reload')}
        </Button>
      </PluginPanelMessage>
    )
  }

  return (
    <iframe
      key={panelFrameKey}
      ref={iframeRef}
      // SECURITY: never add allow-same-origin — the srcdoc frame must stay an
      // opaque origin so plugin UI cannot reach the app DOM, storage, or IPC.
      // The srcdoc itself is the host CSP shell wrapped around plugin HTML.
      sandbox="allow-scripts"
      name={`${PLUGIN_PANEL_FRAME_NAME_PREFIX}${tabKey}`}
      srcDoc={panelDocument ?? ''}
      onLoad={(event) => {
        if (event.currentTarget !== iframeRef.current) {
          return
        }
        const view = pendingView.current
        pendingView.current = null
        if (view) {
          event.currentTarget.contentWindow?.postMessage(
            { type: 'quirky.view.restore', ...view },
            '*'
          )
        }
        setLoadedFrameKey(panelFrameKey)
        if (dialog) {
          event.currentTarget.focus()
        }
      }}
      title={panel.title}
      className="h-full w-full flex-1 border-0 bg-background"
    />
  )
}

export default function PluginPanel({
  tabKey,
  tabId,
  dialog
}: PluginPanelProps): React.JSX.Element {
  const panels = usePluginPanels()
  const panel = isPluginPanelTabKey(tabKey)
    ? (panels.find((entry) => entry.tabKey === tabKey) ?? null)
    : null
  return (
    <PluginPanelSurface
      key={tabKey}
      tabKey={tabKey}
      tabId={tabId}
      dialog={dialog}
      panel={panel}
      client={window.api?.plugins}
    />
  )
}
