import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { randomUUID } from 'expo-crypto'
import { WebView } from 'react-native-webview'
import { z } from 'zod'
import { MOBILE_PANEL_BRIDGE_MAX_CHARS } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import {
  PANEL_ACTION_RESULT_TYPE,
  PANEL_HIDDEN_TOPIC,
  PANEL_PUSH_TYPE,
  PANEL_SHOWN_TOPIC,
  mobilePluginActions,
  panelRequestEnvelope
} from '../../../src/shared/plugins/plugin-panel-session-wire'
import {
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../../src/shared/plugins/plugin-panel-shell'
import type { RuntimePluginPanel } from '../../../src/shared/plugins/runtime-plugin-panels'
import { inlineScriptLiteral } from '../components/inline-script-json'
import { computerMaintenanceStyles as controls } from '../host-screen/computer-maintenance-styles'
import { useAppActive } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-link'
import { mobilePluginPanelTheme } from '../session/mobile-native-chat-visual-theme'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileHostToolPanel } from './bridge/bridge-host-tool-verb'
import { MobileHostToolModal } from './MobileHostToolModal'
import { useHostClient } from '../transport/host-client-hooks'
import type { RpcClient } from '../transport/rpc-client'
import {
  allowsMobilePluginPanelNavigation,
  buildMobilePluginPanelDocument,
  MOBILE_PLUGIN_PANEL_DELIVER
} from './mobile-plugin-panel-document'
import {
  callMobilePluginPanel,
  keepMobilePluginPanelOpen,
  listMobilePluginPanels,
  type OpenMobilePluginPanel
} from './mobile-plugin-panel-rpc'

const REPEATED_LINK_MS = 1_000

const frameMessage = z.discriminatedUnion('kind', [
  z.object({ nonce: z.string(), kind: z.literal('closed') }),
  z.object({
    nonce: z.string(),
    kind: z.literal('link'),
    href: z.url({ protocol: /^https?$/ }).max(4096)
  }),
  z.object({
    nonce: z.string(),
    kind: z.literal('action'),
    data: panelRequestEnvelope.extend({ action: z.enum(mobilePluginActions) })
  })
])

function PanelDocument({
  client,
  panel,
  place,
  onReopen
}: {
  client: RpcClient
  panel: RuntimePluginPanel
  place: MobileHostToolPanel | undefined
  /** Null while its host is away. */
  onReopen: (() => void) | null
}) {
  const t = useMobileTranslation()
  const [theme] = useState(mobilePluginPanelTheme)
  const [opened, setOpened] = useState<OpenMobilePluginPanel | null>(null)
  const [documentRevision, setDocumentRevision] = useState(0)
  const [lost, setLost] = useState(false)
  const [failed, setFailed] = useState(false)
  const webView = useRef<WebView>(null)
  const active = useRef(false)
  const [nonce] = useState(randomUUID)
  const shownHtml = useRef<string | null>(null)
  const allowedRootLoad = useRef(false)
  const lastLink = useRef({ href: '', at: 0 })
  const appActive = useAppActive()
  const wasActive = useRef(appActive)
  const send = (message: unknown) => {
    if (active.current) {
      webView.current?.injectJavaScript(
        `window.${MOBILE_PLUGIN_PANEL_DELIVER}(${inlineScriptLiteral(message)});true;`
      )
    }
  }

  useEffect(() => {
    if (failed) {
      return
    }
    active.current = true
    const unsubscribe = keepMobilePluginPanelOpen(
      client,
      { pluginKey: panel.pluginKey, panelId: panel.id },
      {
        onReady: (next) => {
          // The same document stays up, with what the person was doing in it.
          if (next.html !== shownHtml.current) {
            shownHtml.current = next.html
            allowedRootLoad.current = false
            setDocumentRevision((revision) => revision + 1)
          }
          setOpened(next)
          setLost(false)
        },
        onLost: () => setLost(true),
        onClosed: () => setFailed(true),
        onPush: (push) => send({ type: PANEL_PUSH_TYPE, pushes: [push] })
      }
    )
    return () => {
      active.current = false
      unsubscribe()
    }
  }, [client, failed, panel.id, panel.pluginKey])

  useEffect(() => {
    if (wasActive.current !== appActive) {
      wasActive.current = appActive
      const topic = appActive ? PANEL_SHOWN_TOPIC : PANEL_HIDDEN_TOPIC
      send({ type: PANEL_PUSH_TYPE, pushes: [{ kind: 'publish', topic, data: null }] })
    }
  }, [appActive])

  const html = opened?.html
  const source = useMemo(
    () =>
      html
        ? {
            html: buildMobilePluginPanelDocument(
              html
                .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, theme.colorScheme)
                .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, theme.tokens),
              nonce,
              panel.title,
              place
            )
          }
        : null,
    [html, nonce, panel.title, place, theme]
  )

  const onMessage = (raw: string) => {
    if (!opened || raw.length > MOBILE_PANEL_BRIDGE_MAX_CHARS || !active.current) {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const checked = frameMessage.safeParse(parsed)
    if (!checked.success || checked.data.nonce !== nonce) {
      return
    }
    if (checked.data.kind === 'closed') {
      setFailed(true)
      return
    }
    if (checked.data.kind === 'link') {
      const { href } = checked.data
      const at = Date.now()
      const isRepeated =
        lastLink.current.href === href && at - lastLink.current.at < REPEATED_LINK_MS
      if (opened.opensLinks && !isRepeated) {
        lastLink.current = { href, at }
        openExternalLink(href)
      }
      return
    }
    const { requestId, action, params } = checked.data.data
    void callMobilePluginPanel(client, {
      handle: opened.handle,
      sessionToken: opened.sessionToken,
      action,
      params
    })
      .then(({ outcome }) =>
        send({
          type: PANEL_ACTION_RESULT_TYPE,
          requestId,
          ...outcome,
          ...(!outcome.ok ? { errorCode: outcome.code } : {})
        })
      )
      .catch(() =>
        send({
          type: PANEL_ACTION_RESULT_TYPE,
          requestId,
          ok: false,
          errorCode: 'unavailable',
          error: 'The plugin host is no longer available.'
        })
      )
  }
  if (failed) {
    return (
      <View style={styles.closed}>
        <Text accessibilityRole="alert" style={controls.error}>
          {t('host.plugins.closed', 'The plugin panel closed or its host disconnected.')}
        </Text>
        {onReopen ? (
          <Pressable accessibilityRole="button" style={controls.item} onPress={onReopen}>
            <Text style={controls.heading}>{t('host.plugins.reopen', 'Open again')}</Text>
          </Pressable>
        ) : null}
      </View>
    )
  }
  if (!source) {
    return (
      <ActivityIndicator accessibilityLabel={t('host.plugins.loading', 'Opening plugin panel')} />
    )
  }
  return (
    <>
      {lost ? (
        <Text accessibilityRole="alert" style={controls.secondary}>
          {t(
            'host.plugins.reconnecting',
            'Reconnecting to this host. The panel may be out of date.'
          )}
        </Text>
      ) : null}
      <WebView
        ref={webView}
        key={documentRevision}
        source={source}
        // The native wrapper opens URLs outside its allowlist externally without consulting the callback.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={(request) => {
          if (!allowsMobilePluginPanelNavigation(request.url, request.isTopFrame)) {
            return false
          }
          if (!request.isTopFrame) {
            return true
          }
          if (allowedRootLoad.current) {
            return false
          }
          allowedRootLoad.current = true
          return true
        }}
        onMessage={(event) => onMessage(event.nativeEvent.data)}
        onError={() => setFailed(true)}
        onContentProcessDidTerminate={() => setFailed(true)}
        javaScriptCanOpenWindowsAutomatically={false}
        allowsLinkPreview={false}
        useSharedProcessPool={false}
        allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false}
        incognito
        style={styles.body}
      />
    </>
  )
}

type PluginPanelsProps = {
  hostId: string
  /** The panel to open first, and what it shows. */
  place?: MobileHostToolPanel | undefined
  dismiss: () => void
}

/** Another host starts over, so no panel of the last one stays open. */
export const MobilePluginPanels = (props: PluginPanelsProps) => (
  <HostPluginPanels key={props.hostId} {...props} />
)

function HostPluginPanels({ hostId, place, dismiss }: PluginPanelsProps) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const { client, state } = useHostClient(hostId)
  const [panels, setPanels] = useState<RuntimePluginPanel[] | null>(null)
  const [selected, setSelected] = useState<RuntimePluginPanel | null>(null)
  const [opening, setOpening] = useState(0)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!client || state !== 'connected') {
      return
    }
    let cancelled = false
    setError(false)
    void listMobilePluginPanels(client)
      .then((entries) => {
        if (!cancelled) {
          setPanels(entries)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, state])

  const wanted =
    place &&
    panels?.find(({ pluginKey, id }) => pluginKey === place.pluginKey && id === place.panelId)
  const shown = selected ?? wanted
  const close = () => {
    if (selected) {
      setSelected(null)
    } else {
      dismiss()
    }
  }
  return (
    <MobileHostToolModal
      title={shown?.title ?? t('host.plugins.title', 'Plugins')}
      action={selected ? t('common.back', 'Back') : t('common.close', 'Close')}
      onClose={close}
    >
      {shown && client ? (
        <PanelDocument
          key={`${shown.tabKey}:${opening}`}
          client={client}
          panel={shown}
          place={shown === wanted ? place : undefined}
          onReopen={state === 'connected' ? () => setOpening(opening + 1) : null}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {error || state !== 'connected' ? (
            <Text style={controls.error}>
              {t('host.plugins.unavailable', 'Connect to a compatible host to see its plugins.')}
            </Text>
          ) : panels === null ? (
            <ActivityIndicator
              accessibilityLabel={t('host.plugins.catalogLoading', 'Loading plugins')}
            />
          ) : panels.length === 0 ? (
            <Text style={controls.secondary}>
              {t('host.plugins.empty', 'No enabled main-area plugin panels on this host.')}
            </Text>
          ) : (
            panels.map((panel) => (
              <Pressable
                key={panel.tabKey}
                accessibilityRole="button"
                style={controls.item}
                onPress={() => setSelected(panel)}
              >
                <Text style={controls.heading}>{panel.title}</Text>
                <Text style={controls.secondary}>{panel.pluginName}</Text>
              </Pressable>
            ))
          )}
        </ScrollView>
      )}
    </MobileHostToolModal>
  )
}

const styles = themedStyleSheet(() => ({
  closed: { gap: spacing.sm, paddingHorizontal: spacing.md },
  body: { flex: 1, backgroundColor: colors.bgBase },
  list: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.md }
}))
