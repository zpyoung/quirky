import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { PluginAgentApprovalDialog } from '@/components/settings/PluginAgentApprovalDialog'
import { PluginChatViewSettings } from '@/components/settings/PluginChatViewSettings'
import { PluginExtensionApprovalDialog } from '@/components/settings/PluginExtensionApprovalDialog'
import { PluginMarketplaceBrowser } from '@/components/settings/PluginMarketplaceBrowser'
import { PluginViewApprovalDialog } from '@/components/settings/PluginViewApprovalDialog'
import type {
  PluginApprovalOutcome,
  PluginApprovalRow
} from '../../../src/shared/plugins/plugin-approval'
import { sampleRuntimeStatus } from '../Agents/agent-data'
import { findVisiblePluginDialog, installedPlugin, pending, PluginStoryHost } from './plugin-data'

const getRuntimeStatus = async () => ({ ...sampleRuntimeStatus, capabilities: [] })

const agent: PluginApprovalRow = {
  pluginKey: installedPlugin.pluginKey,
  pluginName: installedPlugin.name,
  pluginVersion: installedPlugin.version,
  subject: { kind: 'agent', id: 'review-assistant' },
  title: 'Review Assistant',
  state: 'pending',
  fingerprint: 'review-assistant-launch-1',
  agent: {
    driver: 'pi-rpc',
    commandLine: ['review-assistant', '--mode', 'review'],
    resolvedPath: '/storybook/bin/review-assistant',
    fullAccess: true
  }
}

const chatView: PluginApprovalRow = {
  pluginKey: installedPlugin.pluginKey,
  pluginName: installedPlugin.name,
  pluginVersion: installedPlugin.version,
  subject: { kind: 'view', id: 'review-view' },
  title: 'Review Chat View',
  state: 'pending',
  fingerprint: 'review-chat-view-1',
  view: { linked: false, defaultFor: [agent.subject.id] }
}

const extension: PluginApprovalRow = {
  pluginKey: installedPlugin.pluginKey,
  pluginName: installedPlugin.name,
  pluginVersion: installedPlugin.version,
  subject: { kind: 'extension', id: 'review-modules' },
  title: agent.title,
  state: 'pending',
  fingerprint: 'review-modules-1',
  extension: {
    modules: [
      { id: 'run-summary', name: 'Run summary', access: 'read', on: false },
      { id: 'check-correction', name: 'Check correction', access: 'write', on: false }
    ],
    allowUntested: false,
    testedVersions: ['0.78.0']
  }
}

function Approval({ row, busy = false }: { row: PluginApprovalRow; busy?: boolean }) {
  const [open, setOpen] = useState(true)
  const [current, setCurrent] = useState(row)
  const close = () => setOpen(false)
  const props = {
    plugin: installedPlugin,
    row,
    onClose: close,
    onApproved: close,
    reload: async () => [current]
  }
  return (
    <PluginStoryHost
      createMethods={() => ({
        decideApproval: async ({
          pluginKey,
          subject,
          reviewedFingerprint,
          decision,
          modules,
          allowUntested,
          cards
        }) => {
          if (busy) {
            return pending<PluginApprovalOutcome>()
          }
          if (
            pluginKey !== row.pluginKey ||
            subject.kind !== row.subject.kind ||
            subject.id !== row.subject.id ||
            reviewedFingerprint !== row.fingerprint
          ) {
            throw new Error('Fixture approval changed')
          }
          const decided: PluginApprovalRow = {
            ...row,
            state: decision === 'approve' ? 'approved' : 'declined',
            ...(row.extension
              ? {
                  extension: {
                    ...row.extension,
                    modules: row.extension.modules.map((module) => ({
                      ...module,
                      on: modules?.includes(module.id) ?? false
                    })),
                    allowUntested: allowUntested ?? false,
                    cards
                  }
                }
              : {})
          }
          setCurrent(decided)
          return { kind: 'decided', row: decided }
        },
        runningAgentChats: async () => []
      })}
    >
      {open && row.subject.kind === 'view' ? (
        <PluginViewApprovalDialog {...props} agents={[agent]} />
      ) : null}
      {open && row.subject.kind === 'extension' ? (
        <PluginExtensionApprovalDialog {...props} />
      ) : null}
      {open && row.subject.kind === 'agent' ? <PluginAgentApprovalDialog {...props} /> : null}
    </PluginStoryHost>
  )
}

const meta = { title: 'Settings/Plugin Approvals' } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

function BuiltInChatViewSettings() {
  const [browsing, setBrowsing] = useState(false)
  return (
    <PluginStoryHost
      createMethods={() => ({
        listMarketplaces: async () => [],
        listMarketplacePlugins: async () => []
      })}
      getRuntimeStatus={getRuntimeStatus}
    >
      {browsing ? (
        <PluginMarketplaceBrowser installedPlugins={[]} onInstalled={async () => {}} />
      ) : (
        <PluginChatViewSettings
          settings={{ chatViewByAgent: {} }}
          onBrowse={() => setBrowsing(true)}
          updateSettings={async () => {}}
        />
      )}
    </PluginStoryHost>
  )
}

export const BuiltInChatViews: Story = {
  render: () => <BuiltInChatViewSettings />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/Every chat uses the built-in one/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Browse plugins' }))
    await expect(await canvas.findByText('No marketplaces configured')).toBeVisible()
  }
}

export const ChatViewTrust: Story = {
  render: () => <Approval row={chatView} />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(
      canvasElement,
      'Let Review Notes draw its own chats?'
    )
    await expect(dialog.getByText('This code runs as part of the Quirky app.')).toBeVisible()
    const allow = dialog.getByRole('button', { name: 'Allow view' })
    await expect(allow).toBeDisabled()
    const trust = dialog.getByRole('checkbox', {
      name: 'I trust this plugin to run as Quirky app code'
    })
    await userEvent.click(trust)
    await expect(allow).toBeEnabled()
    await userEvent.keyboard(' ')
    await expect(allow).toBeDisabled()
    await userEvent.keyboard(' ')
    await userEvent.click(allow)
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const ChatViewNeedsNewReview: Story = {
  render: () => (
    <Approval row={{ ...chatView, state: 'changed', fingerprint: 'review-chat-view-2' }} />
  ),
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await expect(
      dialog.getByText('This changed since you last decided. Review it again.')
    ).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Allow view' })).toBeDisabled()
  }
}

export const ChatViewUnsupported: Story = {
  render: () => (
    <Approval
      row={{
        ...chatView,
        fingerprint: null,
        problem: 'contract-unsupported',
        view: { linked: false, defaultFor: [], requiresKit: 9 }
      }}
    />
  ),
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await expect(dialog.getByText(/This view needs chat-view@9/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Allow view' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Use built-in view' })).toBeEnabled()
  }
}

export const ChatViewAlreadyAllowed: Story = {
  render: () => <Approval row={{ ...chatView, state: 'approved' }} />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await expect(dialog.getByText('You already allowed this.')).toBeVisible()
    await expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument()
  }
}

export const ExtensionModules: Story = {
  render: () => <Approval row={extension} />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(
      canvasElement,
      'Turn on modules inside Review Assistant?'
    )
    const allow = dialog.getByRole('button', { name: 'Allow modules' })
    await expect(allow).toBeDisabled()
    const summary = dialog.getByRole('checkbox', { name: /Run summary/ })
    await userEvent.click(summary)
    await expect(summary).toBeChecked()
    await expect(dialog.getByRole('checkbox', { name: /Check correction/ })).not.toBeChecked()
    await expect(allow).toBeEnabled()
    await userEvent.click(allow)
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const ExtensionAllowing: Story = {
  render: () => <Approval row={extension} busy />,
  async play({ canvasElement, userEvent }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await userEvent.click(dialog.getByRole('checkbox', { name: /Run summary/ }))
    await userEvent.click(dialog.getByRole('button', { name: 'Allow modules' }))
    await expect(dialog.getByRole('button', { name: 'Allow modules' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Keep off' })).toBeDisabled()
  }
}

export const ExtensionFilesMissing: Story = {
  render: () => <Approval row={{ ...extension, problem: 'files-missing', fingerprint: null }} />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await expect(dialog.getByText(/file is missing or unreadable/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Allow modules' })).toBeDisabled()
  }
}

export const AgentProgramTrust: Story = {
  render: () => <Approval row={agent} />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(
      canvasElement,
      'Allow Review Assistant to run an agent?'
    )
    await expect(dialog.getByText('Full access to this Mac.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Allow agent' })).toBeEnabled()
  }
}

export const AgentCommandChanged: Story = {
  render: () => (
    <Approval
      row={{
        ...agent,
        state: 'changed',
        fingerprint: 'review-assistant-launch-2',
        agent: {
          driver: 'pi-rpc',
          commandLine: ['review-assistant', '--mode', 'triage'],
          previousCommandLine: ['review-assistant', '--mode', 'review'],
          resolvedPath: '/storybook/bin/review-assistant',
          fullAccess: true
        }
      }}
    />
  ),
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(
      canvasElement,
      'Review Assistant wants to run a different command'
    )
    await expect(dialog.getByText('New command')).toBeVisible()
    await expect(dialog.getByText(/Before:/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Allow new command' })).toBeEnabled()
  }
}
