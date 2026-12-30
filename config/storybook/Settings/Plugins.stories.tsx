import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { PluginConsentDialog } from '@/components/settings/PluginConsentDialog'
import { PluginDataPurge } from '@/components/settings/PluginDataPurge'
import { PluginDevelopmentSection } from '@/components/settings/PluginDevelopmentSection'
import { PluginInstallDialog } from '@/components/settings/PluginInstallDialog'
import { PluginProjectGrantDialog } from '@/components/settings/PluginProjectGrantDialog'
import { PluginRemoveDialog } from '@/components/settings/PluginRemoveDialog'
import { PluginRollbackDialog } from '@/components/settings/PluginRollbackDialog'
import { PluginSettingsOverview } from '@/components/settings/PluginSettingsOverview'
import { PluginSettingsRow } from '@/components/settings/PluginSettingsRow'
import { PluginStopChatsDialog } from '@/components/settings/PluginStopChatsDialog'
import { pluginPanelTabKey } from '../../../src/shared/plugins/plugin-tab-key'
import { PluginPanelSurface } from '@/components/right-sidebar/PluginPanel'
import { storyEnvironment } from '../environment'
import {
  findVisiblePluginDialog,
  installedPlugin,
  localPath,
  PluginStoryHost,
  releaseHash
} from './plugin-data'

type ListState = 'installed' | 'empty' | 'off' | 'busy' | 'failed'

function Overview({ initial }: { initial: ListState }) {
  const [state, setState] = useState(initial)
  const [plugins, setPlugins] = useState<PluginHostListEntry[]>(
    initial === 'empty' ? [] : [installedPlugin, reviewPlugin]
  )
  const [paths, setPaths] = useState([localPath])
  const [logs, setLogs] = useState(new Set<string>())
  const [review, setReview] = useState<PluginHostListEntry | null>(null)
  const [remove, setRemove] = useState<PluginHostListEntry | null>(null)
  const [rollback, setRollback] = useState<PluginHostListEntry | null>(null)
  const active = state !== 'off'
  const find = (key: string) => plugins.find((entry) => entry.pluginKey === key) ?? null
  return (
    <PluginStoryHost
      createMethods={() => ({
        listMarketplaces: async () => [],
        listMarketplacePlugins: async () => [],
        refreshMarketplaces: async () => [],
        addMarketplace: async () => {
          throw new Error('No marketplace sources are configured in this settings fixture')
        },
        onServicesChanged: () => () => {}
      })}
    >
      <PluginSettingsOverview
        featureEnabled={active}
        featureBusy={false}
        settingsError={null}
        loading={state === 'busy'}
        error={state === 'failed' ? 'Could not load installed plugins.' : null}
        plugins={plugins}
        busyPluginKeys={new Set()}
        openLogs={logs}
        logsByPlugin={{
          [installedPlugin.pluginKey]: {
            loading: false,
            lines: [{ ts: 1767225600000, level: 'info', line: 'Review Notes activated' }]
          }
        }}
        devPaths={paths}
        devPathsBusy={false}
        onToggleFeature={() => setState(active ? 'off' : 'installed')}
        onRefresh={async () => setState('installed')}
        onReview={(key) => setReview(find(key))}
        onToggleEnabled={(plugin) =>
          setPlugins((rows) =>
            rows.map((row) =>
              row === plugin
                ? { ...row, status: row.status === 'disabled' ? 'idle' : 'disabled' }
                : row
            )
          )
        }
        onToggleLogs={(key) =>
          setLogs((previous) => (previous.has(key) ? new Set() : new Set([key])))
        }
        onMarketplaceInstalled={async () => {}}
        onRollbackRequest={(key) => setRollback(find(key))}
        onRemoveRequest={(key) => setRemove(find(key))}
        railListRetry={{ busy: false, retry: () => setState('installed') }}
        onUpdateDevPaths={async (next) => setPaths(next)}
      />
      <PluginConsentDialog
        key={review?.pluginKey}
        plugin={review}
        onDecision={async (key, _fingerprint, decision) => {
          setPlugins((rows) =>
            rows.map((row) =>
              row.pluginKey === key
                ? {
                    ...row,
                    needsReconsent: false,
                    status: decision === 'approve' ? 'idle' : 'disabled'
                  }
                : row
            )
          )
          setReview(null)
        }}
      />
      <PluginRollbackDialog
        plugin={rollback}
        busy={false}
        error={null}
        onCancel={() => setRollback(null)}
        onConfirm={(key) => {
          setPlugins((rows) =>
            rows.map((row) =>
              row.pluginKey === key && row.previousRevision
                ? { ...row, version: row.previousRevision, previousRevision: undefined }
                : row
            )
          )
          setRollback(null)
        }}
      />
      <PluginRemoveDialog
        plugin={remove}
        busy={false}
        onCancel={() => setRemove(null)}
        onConfirm={(key) => {
          setPlugins((rows) => rows.filter((row) => row.pluginKey !== key))
          setRemove(null)
        }}
      />
    </PluginStoryHost>
  )
}

const reviewPlugin: PluginHostListEntry = {
  ...installedPlugin,
  pluginKey: 'fieldwork.release-notebook',
  name: 'Release Notebook',
  status: 'pending',
  source: {
    kind: 'local-path',
    reference: localPath,
    resolvedCommit: null,
    contentHash: releaseHash
  }
}
const changedPlugin: PluginHostListEntry = {
  ...installedPlugin,
  version: '1.4.0',
  status: 'pending',
  needsReconsent: true,
  consentSnapshot: { capabilities: ['storage'], services: [] },
  capabilities: [...installedPlugin.capabilities, { kind: 'records:own', description: '' }]
}

const meta = {
  title: 'Settings/Plugins',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-5xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const Installed: Story = {
  render: (_, { globals }) => {
    const { data } = storyEnvironment(globals)
    return (
      <Overview
        key={data}
        initial={data === 'empty' ? 'empty' : data === 'error' ? 'failed' : 'installed'}
      />
    )
  },
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('tab', { name: /Installed/ }))
    await expect(canvas.getByText('Review Notes')).toBeVisible()
    await expect(canvas.getByText('Needs review')).toBeVisible()
    await userEvent.click(canvas.getByRole('switch', { name: 'Disable Review Notes' }))
    await expect(canvas.getByRole('switch', { name: 'Enable Review Notes' })).not.toBeChecked()
  }
}

function InstalledPluginRow() {
  const [plugin, setPlugin] = useState<PluginHostListEntry | null>(installedPlugin)
  const [question, setQuestion] = useState<'rollback' | 'remove' | null>(null)
  const [logsOpen, setLogsOpen] = useState(false)
  return (
    <PluginStoryHost createMethods={() => ({ onServicesChanged: () => () => {} })}>
      {plugin ? (
        <PluginSettingsRow
          plugin={plugin}
          busy={false}
          logsOpen={logsOpen}
          logsState={{
            loading: false,
            lines: [{ ts: 1767225600000, level: 'info', line: 'Review Notes activated' }]
          }}
          onReview={() => {}}
          onToggleEnabled={(entry) =>
            setPlugin({
              ...entry,
              status: entry.status === 'disabled' ? 'idle' : 'disabled'
            })
          }
          onToggleLogs={() => setLogsOpen((open) => !open)}
          onRollbackRequest={() => setQuestion('rollback')}
          onRemoveRequest={() => setQuestion('remove')}
        />
      ) : null}
      <PluginRollbackDialog
        plugin={question === 'rollback' ? plugin : null}
        busy={false}
        error={null}
        onCancel={() => setQuestion(null)}
        onConfirm={() => {
          setPlugin((entry) =>
            entry?.previousRevision
              ? { ...entry, version: entry.previousRevision, previousRevision: undefined }
              : entry
          )
          setQuestion(null)
        }}
      />
      <PluginRemoveDialog
        plugin={question === 'remove' ? plugin : null}
        busy={false}
        onCancel={() => setQuestion(null)}
        onConfirm={() => {
          setPlugin(null)
          setQuestion(null)
        }}
      />
    </PluginStoryHost>
  )
}

export const InstalledPluginActions: Story = {
  render: () => <InstalledPluginRow />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('Review Notes', { exact: true })).toBeVisible()
    const body = within(canvasElement.ownerDocument.body)
    const actions = canvas.getByRole('button', { name: 'More actions for Review Notes' })
    await userEvent.click(actions)
    await userEvent.click(await body.findByRole('menuitem', { name: 'View logs' }))
    await expect(canvas.getByText(/Review Notes activated/)).toBeVisible()
    await userEvent.click(actions)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Remove' }))
    const confirmation = await findVisiblePluginDialog(canvasElement, 'Remove plugin?')
    await userEvent.click(confirmation.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await expect(canvas.getByText('Review Notes', { exact: true })).toBeVisible()
  }
}

export const NoInstalledPlugins: Story = {
  render: () => <Overview initial="empty" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('tab', { name: /Installed/ }))
    await expect(canvas.getByText('No plugins installed yet')).toBeVisible()
  }
}

export const SystemDisabled: Story = {
  render: () => <Overview initial="off" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('switch', { name: 'Plugin system' })).not.toBeChecked()
    await expect(canvas.getByText(/Turn on the plugin system/)).toBeVisible()
  }
}

export const LoadingInstalled: Story = {
  render: () => <Overview initial="busy" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading plugins…')).toBeVisible()
  }
}

export const InstalledLoadFailed: Story = {
  render: () => <Overview initial="failed" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Could not load installed plugins.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /retry/i }))
    await userEvent.click(canvas.getByRole('tab', { name: /Installed/ }))
    await expect(canvas.getByText('Review Notes')).toBeVisible()
  }
}

function DevelopmentPathsFixture({ busy = false }: { busy?: boolean }) {
  const [paths, setPaths] = useState([localPath])
  return (
    <PluginDevelopmentSection paths={paths} busy={busy} onChange={async (next) => setPaths(next)} />
  )
}

export const DevelopmentPaths: Story = {
  render: () => <DevelopmentPathsFixture />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByText('Development', { exact: true }))
    await expect(canvas.getByText(localPath)).toBeVisible()
    const path = canvas.getByRole('textbox', { name: 'Development plugin folder path' })
    await userEvent.click(path)
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('Enter a plugin folder path.')).toBeVisible()
    await userEvent.type(path, '/storybook/plugins/release-notebook{Enter}')
    await expect(await canvas.findByText('/storybook/plugins/release-notebook')).toBeVisible()
    await expect(path).toHaveValue('')
  }
}

export const SavingDevelopmentPaths: Story = {
  render: () => <DevelopmentPathsFixture busy />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByText('Development', { exact: true }))
    await expect(canvas.getByRole('button', { name: 'Add path' })).toBeDisabled()
  }
}

function DirectInstall() {
  const [open, setOpen] = useState(true)
  return (
    <PluginStoryHost
      createMethods={() => ({
        manage: async (input) => ({
          pluginKey: reviewPlugin.pluginKey,
          generation: input.action === 'preview' ? null : 'release-notebook-1',
          hash: releaseHash
        })
      })}
    >
      <PluginInstallDialog
        open={open}
        onOpenChange={setOpen}
        onInstall={async () => setOpen(false)}
        onApplied={async () => setOpen(false)}
      />
    </PluginStoryHost>
  )
}

export const InstallFromFolder: Story = {
  render: () => <DirectInstall />,
  async play({ canvasElement, userEvent }) {
    const modal = await findVisiblePluginDialog(canvasElement, 'Install plugin')
    await userEvent.type(modal.getByRole('textbox', { name: 'Plugin folder path' }), localPath)
    await userEvent.click(modal.getByRole('button', { name: 'Preview API 2' }))
    await expect(await modal.findByRole('status')).toHaveTextContent(`SHA-256 · ${releaseHash}`)
    await expect(modal.getByRole('button', { name: 'Link folder' })).toBeVisible()
  }
}

export const InstallFromGit: Story = {
  render: () => <DirectInstall />,
  async play({ canvasElement, userEvent }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await userEvent.click(dialog.getByRole('tab', { name: 'Git URL' }))
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Repository URL with #ref' }),
      'https://git.example.invalid/fieldwork/release-notebook'
    )
    await userEvent.click(dialog.getByRole('button', { name: 'Preview API 2' }))
    await expect(dialog.getByText(/Add an explicit #ref/)).toBeVisible()
  }
}

function Consent({ entry }: { entry: PluginHostListEntry }) {
  const [plugin, setPlugin] = useState<PluginHostListEntry | null>(entry)
  return plugin ? (
    <PluginConsentDialog plugin={plugin} onDecision={async () => setPlugin(null)} />
  ) : null
}

export const ConsentRequired: Story = {
  render: () => <Consent entry={reviewPlugin} />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(canvasElement)
    await expect(dialog.getByText('Local folder')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Keep Disabled' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const PermissionsChanged: Story = {
  render: () => <Consent entry={changedPlugin} />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement)
    await expect(dialog.getByText(/changed since you last reviewed/)).toBeVisible()
    await expect(dialog.getByText('New')).toBeVisible()
    await expect(dialog.getByText('Read and write private project records')).toBeVisible()
    await expect(dialog.getByText('Already allowed')).toBeVisible()
  }
}

function ProjectGrants({ empty = false, failed = false }: { empty?: boolean; failed?: boolean }) {
  const [plugin, setPlugin] = useState<PluginHostListEntry | null>(installedPlugin)
  return (
    <PluginStoryHost
      createMethods={() => ({
        listProjectChoices: async () => {
          if (failed) {
            throw new Error('Fixture project list unavailable')
          }
          return empty
            ? []
            : [
                { key: 'atlas', name: 'Atlas', kind: 'project' },
                { key: 'field-notes', name: 'Field Notes', kind: 'folder' }
              ]
        }
      })}
    >
      <PluginProjectGrantDialog
        plugin={plugin}
        onCancel={() => setPlugin(null)}
        onSave={async () => setPlugin(null)}
      />
    </PluginStoryHost>
  )
}

export const ChooseProjects: Story = {
  render: () => <ProjectGrants />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(canvasElement, 'Choose projects')
    await expect(await dialog.findByRole('checkbox', { name: 'Atlas' })).toBeChecked()
    const folder = dialog.getByRole('checkbox', { name: /Field Notes/ })
    await expect(folder).not.toBeChecked()
    await userEvent.click(folder)
    await expect(folder).toBeChecked()
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const NoProjectsToGrant: Story = {
  render: () => <ProjectGrants empty />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Choose projects')
    await expect(await dialog.findByText('Add a project or folder workspace first.')).toBeVisible()
  }
}

export const ProjectsUnavailable: Story = {
  render: () => <ProjectGrants failed />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Choose projects')
    await expect(await dialog.findByText('Could not load projects.')).toBeVisible()
  }
}

function LifecycleDialog({
  action,
  busy = false,
  failure = null
}: {
  action: 'rollback' | 'remove'
  busy?: boolean
  failure?: string | null
}) {
  const [plugin, setPlugin] = useState<PluginHostListEntry | null>(installedPlugin)
  const [error, setError] = useState(failure)
  const close = () => setPlugin(null)
  return action === 'remove' ? (
    <PluginRemoveDialog plugin={plugin} busy={busy} onCancel={close} onConfirm={close} />
  ) : (
    <PluginRollbackDialog
      plugin={plugin}
      busy={busy}
      error={error}
      onCancel={close}
      onConfirm={() => (error ? close() : setError('Could not restore the previous version.'))}
    />
  )
}

export const Rollback: Story = {
  render: () => <LifecycleDialog action="rollback" />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Roll back plugin?')
    await expect(dialog.getByText(/restores its previous immutable version/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  }
}

export const RollbackFailed: Story = {
  render: () => (
    <LifecycleDialog action="rollback" failure="Could not restore the previous version." />
  ),
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(canvasElement, 'Roll back plugin?')
    await expect(dialog.getByText('Could not restore the previous version.')).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: 'Roll back plugin' }))
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const Removing: Story = {
  render: () => <LifecycleDialog action="remove" busy />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Remove plugin?')
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  }
}

export const Remove: Story = {
  render: () => <LifecycleDialog action="remove" />,
  async play({ canvasElement }) {
    const dialog = await findVisiblePluginDialog(canvasElement, 'Remove plugin?')
    await expect(dialog.getByText(/Preferences and project records are kept/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  }
}

function StopRunningChats() {
  const [open, setOpen] = useState(true)
  return open ? (
    <PluginStopChatsDialog
      chats={[
        {
          sessionId: 'review-chat-1',
          title: 'Review release checklist',
          agentName: 'Review Assistant'
        }
      ]}
      confirmLabel="Stop and disable"
      onAnswer={() => setOpen(false)}
    />
  ) : null
}

export const RunningChatsBlockDisable: Story = {
  render: () => <StopRunningChats />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await findVisiblePluginDialog(canvasElement, 'Stop running chats?')
    await expect(dialog.getByText('Review release checklist')).toBeVisible()
    const keepRunning = dialog.getByRole('button', { name: 'Keep running' })
    await expect(keepRunning).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(body.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

export const DeletePluginData: Story = {
  render: () => (
    <PluginStoryHost
      createMethods={() => ({
        manage: async (request) => {
          if (
            request.action !== 'purge' ||
            request.pluginKey !== installedPlugin.pluginKey ||
            request.revision !== releaseHash
          ) {
            throw new Error('Unexpected fixture data purge')
          }
          return { pluginKey: request.pluginKey, generation: null }
        }
      })}
    >
      <PluginDataPurge plugin={{ ...installedPlugin, status: 'disabled', revision: releaseHash }} />
    </PluginStoryHost>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Delete plugin data' }))
    const dialog = await findVisiblePluginDialog(
      canvasElement,
      `Delete plugin data · ${installedPlugin.pluginKey}`
    )
    await expect(dialog.getByText(/preferences, records and jobs for atlas/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Delete permanently' })).toBeEnabled()
  }
}

export const PanelUnavailable: Story = {
  render: () => (
    <PluginPanelSurface
      tabKey={pluginPanelTabKey(installedPlugin.pluginKey, 'notes')}
      panel={null}
      client={undefined}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('This plugin panel is no longer available.')).toBeVisible()
  }
}
