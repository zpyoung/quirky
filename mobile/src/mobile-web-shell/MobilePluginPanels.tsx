import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { randomUUID } from 'expo-crypto'
import { WebView } from 'react-native-webview'
import { z } from 'zod'
import { MOBILE_PANEL_BRIDGE_MAX_CHARS } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import { mobilePluginActions } from '../../../src/shared/plugins/plugin-panel-session-wire'
import {
  PANEL_ACTION_RESULT_TYPE,
  PANEL_PUSH_TYPE,
  panelActionRequestSchema
} from '../../../src/shared/plugins/plugin-panel-bridge'
import {
  PANEL_DESIGN_TOKEN_ALLOWLIST,
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../../src/shared/plugins/plugin-panel-shell'
import type { RuntimePluginPanel } from '../../../src/shared/plugins/runtime-plugin-panels'
import { inlineScriptLiteral } from '../components/inline-script-json'
import { computerMaintenanceStyles as controls } from '../host-screen/computer-maintenance-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { MOBILE_NATIVE_CHAT_VISUAL_THEME } from '../session/mobile-native-chat-visual-theme'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useHostClient } from '../transport/host-client-hooks'
import type { RpcClient } from '../transport/rpc-client'
import {
  allowsMobilePluginPanelNavigation,
  buildMobilePluginPanelDocument,
  MOBILE_PLUGIN_PANEL_DELIVER
} from './mobile-plugin-panel-document'
import {
  callMobilePluginPanel,
  listMobilePluginPanels,
  subscribeMobilePluginPanel
} from './mobile-plugin-panel-rpc'

const frameMessage = z.discriminatedUnion('kind', [
  z.object({ nonce: z.string(), kind: z.literal('closed') }),
  z.object({
    nonce: z.string(),
    kind: z.literal('action'),
    data: panelActionRequestSchema.extend({ action: z.enum(mobilePluginActions) })
  })
])

function PanelDocument({ client, panel }: { client: RpcClient; panel: RuntimePluginPanel }) {
  const t = useMobileTranslation()
  const [theme] = useState(() => {
    const { colorScheme, tokens } = MOBILE_NATIVE_CHAT_VISUAL_THEME
    return {
      colorScheme,
      tokens: PANEL_DESIGN_TOKEN_ALLOWLIST.map((key) => `${key}:${tokens[key]};`).join('')
    }
  })
  const [opened, setOpened] = useState<{ html: string; sessionToken: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const webView = useRef<WebView>(null)
  const active = useRef(false)
  const [handle] = useState(randomUUID)
  const [nonce] = useState(randomUUID)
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
    const unsubscribe = subscribeMobilePluginPanel(
      client,
      { pluginKey: panel.pluginKey, panelId: panel.id, handle },
      {
        onReady: setOpened,
        onClosed: () => setFailed(true),
        onPush: (push) => send({ type: PANEL_PUSH_TYPE, pushes: [push] })
      }
    )
    return () => {
      active.current = false
      unsubscribe()
    }
  }, [client, failed, handle, panel.id, panel.pluginKey])

  const source = useMemo(
    () =>
      opened
        ? {
            html: buildMobilePluginPanelDocument(
              opened.html
                .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, theme.colorScheme)
                .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, theme.tokens),
              nonce,
              panel.title
            )
          }
        : null,
    [opened, nonce, panel.title, theme]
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
      handle,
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
    <WebView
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
  )
}

export function MobilePluginPanels({ hostId, dismiss }: { hostId: string; dismiss: () => void }) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const { client, state } = useHostClient(hostId)
  const [panels, setPanels] = useState<RuntimePluginPanel[] | null>(null)
  const [selected, setSelected] = useState<RuntimePluginPanel | null>(null)
  const [error, setError] = useState(false)
  const insets = useWindowSafeAreaInsets()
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
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      <View style={[styles.surface, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={[controls.row, styles.header]}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={[controls.heading, styles.heading]}
          >
            {selected?.title ?? t('host.plugins.title', 'Plugins')}
          </Text>
          <Pressable accessibilityRole="button" style={controls.button} onPress={close}>
            <Text style={controls.buttonLabel}>
              {selected ? t('common.back', 'Back') : t('common.close', 'Close')}
            </Text>
          </Pressable>
        </View>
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
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  surface: { flex: 1, backgroundColor: colors.bgBase },
  body: { flex: 1, backgroundColor: colors.bgBase },
  heading: { flex: 1 },
  header: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  list: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.md }
}))
