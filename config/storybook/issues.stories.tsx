import type { Meta, StoryObj } from '@storybook/react-vite'
import { useLayoutEffect, useRef } from 'react'
import { createPanelBridgeMessageHandler } from '@/components/right-sidebar/plugin-panel-bridge-host'
import { buildPanelDesignTokenCss } from '@/components/right-sidebar/plugin-panel-design-token-css'
import { commandsInvokeParams } from '../../src/shared/plugins/plugin-host-api'
import {
  buildPluginPanelShellHtml,
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_LANGUAGE_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../src/shared/plugins/plugin-panel-shell'
import markup from '../../plugins/issues/src/ui/tracker.html?raw'
import styles from '../../plugins/issues/src/ui/tracker.css?inline'
import script from '../../plugins/issues/src/ui/tracker.js?inline'
import { createIssuesData, projectKey } from './issues-data'

const shell = buildPluginPanelShellHtml(
  `<style>${styles}</style>${markup}<script>${script}</script>`
)
const screens = ['List', 'Board', 'Detail', 'New issue', 'Triage', 'Empty'] as const
type Screen = (typeof screens)[number]

function IssuesPanel({ screen, dark }: { screen: Screen; dark: boolean }) {
  const panel = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const frame = panel.current
    if (!frame) {
      return
    }
    const root = document.documentElement.classList
    const wasDark = root.contains('dark')
    root.toggle('dark', dark)
    const { invoke } = createIssuesData(screen === 'Empty')
    const receive = createPanelBridgeMessageHandler({
      sessionToken: crypto.randomUUID(),
      getPanelWindow: () => panel.current?.contentWindow ?? null,
      async callPanelAction({ action, params }) {
        if (action !== 'commands.invoke') {
          return { ok: false, code: 'unavailable', error: 'This action requires the desktop host.' }
        }
        const { id, args } = commandsInvokeParams.parse(params)
        return { ok: true, value: { result: await invoke(id, args) } }
      }
    })
    window.addEventListener('message', receive)
    frame.srcdoc = shell
      .replace(PANEL_SHELL_LANGUAGE_PLACEHOLDER, 'en')
      .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, dark ? 'dark' : 'light')
      .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, buildPanelDesignTokenCss())
    return () => {
      window.removeEventListener('message', receive)
      root.toggle('dark', wasDark)
    }
  }, [screen, dark])

  function restoreView() {
    if (screen === 'List' || screen === 'Empty') {
      return
    }
    panel.current?.contentWindow?.postMessage(
      {
        type: 'quirky.view.restore',
        version: 1,
        value: {
          key: projectKey,
          page: screen === 'Board' ? 'Issues' : screen === 'New issue' ? 'Edit' : screen,
          board: screen === 'Board',
          id: screen === 'Detail' ? 'QRK-1' : '',
          pages: [],
          filters: {}
        }
      },
      '*'
    )
  }

  return (
    <iframe
      ref={panel}
      title="Issues"
      sandbox="allow-scripts"
      onLoad={restoreView}
      className="block h-dvh min-h-96 w-full border-0"
    />
  )
}

type Args = { screen: Screen }
const meta: Meta<Args> = {
  title: 'Plugins/Issues',
  argTypes: { screen: { control: 'select', options: screens } },
  render: ({ screen }, { globals }) => (
    <IssuesPanel
      key={`${screen}:${globals.theme}`}
      screen={screen}
      dark={globals.theme === 'dark'}
    />
  )
}

export default meta
type Story = StoryObj<Args>

export const List: Story = { args: { screen: 'List' } }
export const Board: Story = { args: { screen: 'Board' } }
export const Detail: Story = { args: { screen: 'Detail' } }
export const NewIssue: Story = { args: { screen: 'New issue' } }
export const Triage: Story = { args: { screen: 'Triage' } }
export const Empty: Story = { args: { screen: 'Empty' } }
