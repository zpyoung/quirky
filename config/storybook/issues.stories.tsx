import type { Meta, StoryObj } from '@storybook/react-vite'
import { commandsInvokeParams } from '../../src/shared/plugins/plugin-host-api'
import markup from '../../plugins/issues/src/ui/tracker.html?raw'
import styles from '../../plugins/issues/src/ui/tracker.css?inline'
import script from '../../plugins/issues/src/ui/tracker.js?inline'
import { createIssuesData } from './issues-data'
import { createPluginPanelRender } from './plugin-panel'

const screens = ['List', 'Board', 'Detail', 'New issue', 'Triage', 'Empty'] as const
type Args = { screen: (typeof screens)[number] }

const renderIssuesPanel = createPluginPanelRender<Args>({
  title: 'Issues',
  content: `<style>${styles}</style>${markup}<script>${script}</script>`,
  createSession(environment, { screen }) {
    const { detail, invoke, problem, projectKey } = createIssuesData(
      screen === 'Empty' && environment.data !== 'error'
        ? { ...environment, data: 'empty' }
        : environment
    )
    const initialIssue = screen === 'Detail' ? detail('QRK-1') : null
    const restore =
      !problem && screen !== 'List' && screen !== 'Empty' && (screen !== 'Detail' || initialIssue)
        ? {
            type: 'quirky.view.restore',
            version: 1,
            value: {
              key: projectKey,
              page: screen === 'Board' ? 'Issues' : screen === 'New issue' ? 'Edit' : screen,
              board: screen === 'Board',
              id: initialIssue?.issue.id ?? '',
              pages: [],
              filters: {}
            }
          }
        : null

    return {
      async callPanelAction({ action, params }) {
        if (action !== 'commands.invoke') {
          return { ok: false, code: 'unavailable', error: 'This action requires the desktop host.' }
        }
        const { id, args } = commandsInvokeParams.parse(params)
        if (problem && id === 'panel.projects') {
          // Startup expects a project session, not a command-level error. Let the tracker
          // display the rejected call in its own alert instead of adding a second host alert.
          return { ok: false, code: 'unavailable', error: problem }
        }
        return { ok: true, value: { result: await invoke(id, args) } }
      },
      ...(restore && { onLoad: (panelWindow: Window) => panelWindow.postMessage(restore, '*') })
    }
  }
})

const meta: Meta<Args> = {
  title: 'Plugins/Issues',
  argTypes: { screen: { control: 'select', options: screens } },
  render: renderIssuesPanel
}

export default meta
type Story = StoryObj<Args>

export const List: Story = { args: { screen: 'List' } }
export const Board: Story = { args: { screen: 'Board' } }
export const Detail: Story = { args: { screen: 'Detail' } }
export const NewIssue: Story = { args: { screen: 'New issue' } }
export const Triage: Story = { args: { screen: 'Triage' } }
export const Empty: Story = { args: { screen: 'Empty' } }
