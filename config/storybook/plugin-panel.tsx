import { useLayoutEffect, useRef, useState } from 'react'
import {
  createPanelBridgeMessageHandler,
  type PanelBridgeHostOptions
} from '@/components/right-sidebar/plugin-panel-bridge-host'
import { buildPanelDesignTokenCss } from '@/components/right-sidebar/plugin-panel-design-token-css'
import {
  buildPluginPanelShellHtml,
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_LANGUAGE_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../src/shared/plugins/plugin-panel-shell'
import { storyEnvironment, type StoryEnvironment } from './environment'

type PanelSession = {
  callPanelAction: PanelBridgeHostOptions['callPanelAction']
  onLoad?: (panelWindow: Window) => void
}

type PluginPanelOptions<Args> = {
  title: string
  content: string
  createSession: (environment: StoryEnvironment, args: Args) => PanelSession
}

function panelTokenCss(theme: StoryEnvironment['theme']): string {
  const root = document.documentElement.classList
  const wasDark = root.contains('dark')
  root.toggle('dark', theme === 'dark')
  try {
    return buildPanelDesignTokenCss()
  } finally {
    root.toggle('dark', wasDark)
  }
}

/** Render the plugin document in a sandbox with a Storybook-only preview host. */
export function createPluginPanelRender<Args>({
  title,
  content,
  createSession
}: PluginPanelOptions<Args>) {
  const shell = buildPluginPanelShellHtml(content)

  function PanelPreview({ args, environment }: { args: Args; environment: StoryEnvironment }) {
    const panel = useRef<HTMLIFrameElement>(null)
    // The render key ties this snapshot to a single story configuration.
    const [configuration] = useState(() => ({ args, environment }))

    useLayoutEffect(() => {
      const frame = panel.current
      if (!frame) {
        return
      }
      const { theme } = configuration.environment
      const { callPanelAction, onLoad } = createSession(
        configuration.environment,
        configuration.args
      )
      const srcdoc = shell
        .replace(PANEL_SHELL_LANGUAGE_PLACEHOLDER, 'en')
        .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, theme)
        .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, () => panelTokenCss(theme))
      let active = true
      const receive = createPanelBridgeMessageHandler({
        sessionToken: crypto.randomUUID(),
        getPanelWindow: () => frame.contentWindow,
        isActive: () => active,
        async callPanelAction(call) {
          return callPanelAction(call)
        },
        // Storybook panels never delegate external links to the desktop host.
        openLink: async () => undefined
      })
      const restore = () => {
        if (active && frame.contentWindow) {
          onLoad?.(frame.contentWindow)
        }
      }
      if (onLoad) {
        frame.addEventListener('load', restore, { once: true })
      }
      window.addEventListener('message', receive)
      frame.srcdoc = srcdoc
      return () => {
        active = false
        window.removeEventListener('message', receive)
        frame.removeEventListener('load', restore)
      }
    }, [configuration])

    return (
      <iframe
        ref={panel}
        title={title}
        sandbox="allow-scripts"
        style={{ display: 'block', height: '100dvh', minHeight: '24rem', width: '100%', border: 0 }}
      />
    )
  }

  return (args: Args, { id, globals }: { id: string; globals: Record<string, unknown> }) => (
    <PanelPreview
      key={JSON.stringify([id, args, globals])}
      args={args}
      environment={storyEnvironment(globals)}
    />
  )
}
