import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text } from 'react-native'
import { randomUUID } from 'expo-crypto'
import { WebView } from 'react-native-webview'
import { z } from 'zod'
import { MOBILE_PANEL_BRIDGE_MAX_CHARS } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import {
  PANEL_ACTION_RESULT_TYPE,
  PANEL_PUSH_TYPE,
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
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { mobilePluginPanelTheme } from '../session/mobile-native-chat-visual-theme'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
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

const frameMessage = z.discriminatedUnion('kind', [
  z.object({ nonce: z.string(), kind: z.literal('closed') }),
  z.object({
    nonce: z.string(),
    kind: z.literal('action'),
    data: panelRequestEnvelope.extend({ action: z.enum(mobilePluginActions) })
  })
])

function PanelDocument({ client, panel }: { client: RpcClient; panel: RuntimePluginPanel }) {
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
              panel.title
            )
          }
        : null,
    [html, nonce, panel.title, theme]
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
      <Text accessibilityRole="alert" style={controls.error}>
        {t('host.plugins.closed', 'The plugin panel closed or its host disconnected.')}
      </Text>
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

export function MobilePluginPanels({ hostId, dismiss }: { hostId: string; dismiss: () => void }) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const { client, state } = useHostClient(hostId)
  const [panels, setPanels] = useState<RuntimePluginPanel[] | null>(null)
  const [selected, setSelected] = useState<RuntimePluginPanel | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!client || state !== 'connected') {
      return
    }
    let cancelled = false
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

  const close = () => {
    if (selected) {
      setSelected(null)
    } else {
      dismiss()
    }
  }
  return (
    <MobileHostToolModal
      title={selected?.title ?? t('host.plugins.title', 'Plugins')}
      action={selected ? t('common.back', 'Back') : t('common.close', 'Close')}
      onClose={close}
    >
      {selected && client ? (
        <PanelDocument key={selected.tabKey} client={client} panel={selected} />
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
  body: { flex: 1, backgroundColor: colors.bgBase },
  list: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.md }
}))
