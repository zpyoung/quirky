import type { Meta, StoryObj } from '@storybook/react-vite'
import { commandsInvokeParams } from '../../src/shared/plugins/plugin-host-api'
import { PANEL_PUSH_TYPE } from '../../src/shared/plugins/plugin-panel-bridge'
import { buildPluginPanelShellHtml } from '../../src/shared/plugins/plugin-panel-shell'
import type { PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import type { DebateExportDraft } from '@/components/chat/consult/use-consult'
import markup from '../../plugins/issues/src/ui/tracker.html?raw'
import styles from '../../plugins/issues/src/ui/tracker.css?inline'
import script from '../../plugins/issues/src/ui/tracker.js?inline'
import { createIssuesData, issueGroupId } from './issues-data'
import { previewIssueTitle } from './issue-samples'
import { createPluginPanelRender } from './plugin-panel'
import { workflowId, workflowRunId } from './Plugins/issue-workflows'

const screens = [
  'List',
  'Board',
  'Detail',
  'New issue',
  'Triage',
  'Empty',
  'Group inbox',
  'Settings',
  'Read-only settings',
  'Approvals',
  'Empty approvals',
  'Workflows',
  'Empty workflows',
  'Rule',
  'Runs',
  'Empty runs',
  'Run',
  'Decisions',
  'Decision',
  'Quick create',
  'Duplicate',
  'Conflict',
  'Workflow review',
  'Split board',
  'Empty decisions',
  'Load failure',
  'Loading',
  'Slot'
] as const
type Args = {
  screen: (typeof screens)[number]
  target?: PanelSlotTarget
  exportedDraft?: DebateExportDraft
}

const trackerContent = `<style>${styles}</style>${markup}<script>${script}</script>`

// The opaque iframe cannot be queried from Storybook's play function. This
// narrow driver lives only in the host story's document and uses the real form.
const quickIssueStoryMessage = 'storybook.issues.quick-create'
export const quickIssueStoryShell = buildPluginPanelShellHtml(`${trackerContent}<script>
  window.addEventListener('message', (event) => {
    if (event.source !== parent || event.data?.type !== '${quickIssueStoryMessage}') return
    const reply = event.ports[0]
    if (!reply) return
    const form = document.querySelector('form[aria-label="New issue"]')
    const title = form?.querySelector('[name="title"]')
    if (title) {
      switch (event.data.step) {
        case 'draft':
          title.value = 'Keep the queue keyboard-accessible'
          title.dispatchEvent(new Event('input', { bubbles: true }))
          break
        case 'escape':
          title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
          break
        case 'cancel':
          form.querySelector('.actions button:last-child')?.click()
          break
        case 'create':
          // The opaque panel sandbox disallows native form submission.
          title.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true
          }))
          break
      }
    }
    reply.postMessage(title ? { title: title.value } : null)
    reply.close()
  })
</script>`)

export function quickIssueStoryForm(
  frame: HTMLIFrameElement,
  step: 'read' | 'draft' | 'escape' | 'cancel' | 'create' = 'read'
): Promise<{ title: string } | null> {
  const panelWindow = frame.contentWindow
  if (!panelWindow) {
    return Promise.resolve(null)
  }
  const { promise, resolve } = Promise.withResolvers<{ title: string } | null>()
  const { port1, port2 } = new MessageChannel()
  const timer = window.setTimeout(() => {
    port1.close()
    resolve(null)
  }, 200)
  port1.onmessage = ({ data }) => {
    window.clearTimeout(timer)
    port1.close()
    resolve(data)
  }
  panelWindow.postMessage({ type: quickIssueStoryMessage, step }, '*', [port2])
  return promise
}

export const renderIssuesPanel = createPluginPanelRender<Args>({
  title: 'Issues',
  content: trackerContent,
  createSession(environment, { screen, target, exportedDraft }) {
    const empty = [
      'Empty',
      'Empty approvals',
      'Empty workflows',
      'Empty runs',
      'Empty decisions'
    ].includes(screen)
    const group = screen === 'Group inbox' || target?.slotId === 'issues.group'
    const { detail, invoke, problem, projectKey } = createIssuesData(
      empty && environment.data !== 'error' ? { ...environment, data: 'empty' } : environment,
      {
        group,
        readOnly: screen === 'Read-only settings',
        workflowProposal: screen === 'Workflow review',
        exportedDecision: exportedDraft && {
          title: exportedDraft.title,
          context: exportedDraft.context,
          decision: exportedDraft.summary,
          consequences: exportedDraft.openPoints,
          status: 'accepted'
        }
      }
    )
    const initialIssue = detail('QRK-1')?.issue
    const pages: Partial<Record<Args['screen'], string>> = {
      Board: 'Issues',
      'New issue': 'Edit',
      'Read-only settings': 'Settings',
      'Group inbox': 'Issues',
      Approvals: 'Reviews',
      'Empty approvals': 'Reviews',
      'Empty workflows': 'Workflows',
      'Empty runs': 'Runs',
      Duplicate: 'Edit',
      Conflict: 'Detail',
      'Workflow review': 'Rule',
      'Split board': 'Detail',
      'Empty decisions': 'Decisions'
    }
    const page = pages[screen] ?? screen
    const recordId =
      screen === 'Decision'
        ? 'QRK-D1'
        : screen === 'Rule' || screen === 'Workflow review'
          ? workflowId
          : screen === 'Run'
            ? workflowRunId
            : ['Detail', 'Conflict', 'Split board'].includes(screen)
              ? initialIssue?.id
              : ''
    const drafts = {
      ...(screen === 'Duplicate' && {
        [JSON.stringify([projectKey, 'Edit', ''])]: {
          record: '',
          revision: '',
          changes: { title: previewIssueTitle }
        }
      }),
      ...(screen === 'Conflict' &&
        initialIssue && {
          [JSON.stringify([projectKey, 'Inline', `${initialIssue.uid}:title`])]: {
            base: 'Keep the selected issue visible',
            text: 'Restore the selected issue and scroll position'
          }
        })
    }
    let failNext = screen === 'Load failure'

    return {
      async callPanelAction({ action, params }) {
        if (action !== 'commands.invoke') {
          return { ok: false, code: 'unavailable', error: 'This action requires the desktop host.' }
        }
        const { id, args } = commandsInvokeParams.parse(params)
        if (screen === 'Loading' && id === 'panel.projects') {
          const { promise, resolve } = Promise.withResolvers<void>()
          window.setTimeout(resolve, 1500)
          await promise
        }
        if (id === 'panel.projects' && (problem || failNext)) {
          failNext = false
          // Startup expects a project session, not a command-level error.
          return {
            ok: false,
            code: 'unavailable',
            error: problem ?? 'Could not load issues. Refresh to try again.'
          }
        }
        return { ok: true, value: { result: await invoke(id, args) } }
      },
      onLoad(panelWindow) {
        if (problem) {
          return
        }
        if (screen === 'Quick create' || target) {
          panelWindow.postMessage(
            {
              type: PANEL_PUSH_TYPE,
              pushes: target
                ? [
                    {
                      kind: 'panel-slot',
                      ...target,
                      projectKey: target.projectKey ? projectKey : undefined,
                      groupId: group ? issueGroupId : target.groupId
                    }
                  ]
                : [
                    {
                      kind: 'panel-command',
                      command: 'newIssue',
                      presentation: 'dialog',
                      selection: {
                        projectKey,
                        editor: { path: 'plugins/issues/src/ui/tracker.js', line: 41 }
                      }
                    }
                  ]
            },
            '*'
          )
        } else if (
          !['List', 'Empty', 'Load failure', 'Loading', 'Slot'].includes(screen) &&
          recordId !== undefined
        ) {
          panelWindow.postMessage(
            {
              type: 'quirky.view.restore',
              version: 1,
              value: {
                key: group ? `group:${issueGroupId}` : projectKey,
                page,
                board: screen === 'Board' || screen === 'Split board',
                id: recordId,
                pages: [],
                filters: {},
                drafts
              }
            },
            '*'
          )
        }
      }
    }
  }
})

const meta: Meta<Args> = {
  title: 'Plugins/Issues',
  tags: ['bundled'],
  excludeStories: ['renderIssuesPanel', 'quickIssueStoryShell', 'quickIssueStoryForm'],
  parameters: {
    docs: {
      description: {
        component:
          'The bundled Issues tracker in its production sandbox. Each preview starts with a fresh local ledger.'
      }
    }
  },
  argTypes: { screen: { control: 'select', options: screens }, target: { control: false } },
  render: renderIssuesPanel
}

export default meta
type Story = StoryObj<Args>

export const List: Story = { args: { screen: 'List' } }
export const Board: Story = { args: { screen: 'Board' } }
export const Detail: Story = { args: { screen: 'Detail' } }
export const SplitBoard: Story = { args: { screen: 'Split board' } }
export const NewIssue: Story = { args: { screen: 'New issue' } }
export const Triage: Story = { args: { screen: 'Triage' } }
export const Empty: Story = { args: { screen: 'Empty' } }
export const GroupInbox: Story = { args: { screen: 'Group inbox' } }
export const ProjectSettings: Story = { args: { screen: 'Settings' } }
export const ReadOnlySettings: Story = { args: { screen: 'Read-only settings' } }
export const Approvals: Story = { args: { screen: 'Approvals' } }
export const EmptyApprovals: Story = { args: { screen: 'Empty approvals' } }
export const Workflows: Story = { args: { screen: 'Workflows' } }
export const EmptyWorkflows: Story = { args: { screen: 'Empty workflows' } }
export const WorkflowEditor: Story = { args: { screen: 'Rule' } }
export const Runs: Story = { args: { screen: 'Runs' } }
export const EmptyRuns: Story = { args: { screen: 'Empty runs' } }
export const FailedRun: Story = { args: { screen: 'Run' } }
export const Decisions: Story = { args: { screen: 'Decisions' } }
export const EmptyDecisions: Story = { args: { screen: 'Empty decisions' } }
export const DecisionReview: Story = { args: { screen: 'Decision' } }
export const QuickCreate: Story = { args: { screen: 'Quick create' } }
export const PossibleDuplicate: Story = { args: { screen: 'Duplicate' } }
export const EditConflict: Story = { args: { screen: 'Conflict' } }
export const LoadFailure: Story = { args: { screen: 'Load failure' } }
export const Loading: Story = { args: { screen: 'Loading' } }
export const WorkflowReview: Story = { args: { screen: 'Workflow review' } }
