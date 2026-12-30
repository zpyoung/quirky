import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import Landing from '@/components/Landing'
import { useAppStore } from '@/store'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { CloneStep } from '@/components/sidebar/AddRepoCloneStep'
import { CreateStep } from '@/components/sidebar/AddRepoCreateStep'
import { AddRepoLocalStartStep } from '@/components/sidebar/AddRepoStartSteps'
import { AddRepoNestedImportStep } from '@/components/sidebar/AddRepoNestedImportStep'
import AddProjectFromFolderDialog from '@/components/sidebar/AddProjectFromFolderDialog'
import { RemoteStep } from '@/components/sidebar/AddRepoRemoteStep'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { ComposerPreview } from './Create.stories'
import {
  buildHost,
  folderProject,
  gitProject,
  nestedScan,
  seedWorkspaceBridge,
  seedWorkspaceStore,
  useWorkspaceFixture
} from './workspace-data'

type Screen = 'landing' | 'local' | 'clone' | 'ssh' | 'nested' | 'create' | 'local-confirm'
type Scenario = 'default' | 'busy' | 'denied' | 'offline' | 'empty'
type Args = { screen: Screen; scenario: Scenario }

const ignore = (): void => {}
const refreshPreflightStatus = async (): Promise<void> => {}
const localPermissionMessage = 'Permission denied reading /projects/atlas.'
const installLocalConfirmation = (): (() => void) =>
  seedWorkspaceStore(['activeModal', 'modalData', 'addRepoPath'], {
    activeModal: 'confirm-add-project-from-folder',
    modalData: { folderPath: gitProject.path },
    addRepoPath: async () => {
      throw new Error(localPermissionMessage)
    }
  })

function LocalConfirmationPreview() {
  const ready = useWorkspaceFixture(installLocalConfirmation)
  return ready ? <AddProjectFromFolderDialog /> : null
}

function WorkspaceEntry({ environment, ...args }: Args & { environment: StoryEnvironment }) {
  const [composerMode, setComposerMode] = useState<'empty' | 'default' | null>(null)
  if (composerMode !== null) {
    return <ComposerPreview mode={composerMode} environment={environment} />
  }
  return (
    <AddProjectPreview
      {...args}
      workspace={environment.workspace}
      onOpenComposer={() => {
        setComposerMode(useAppStore.getState().repos.length === 0 ? 'empty' : 'default')
      }}
    />
  )
}

function AddProjectPreview({
  screen,
  scenario,
  workspace,
  onOpenComposer
}: Args & { workspace: StoryEnvironment['workspace']; onOpenComposer: () => void }) {
  const [step, setStep] = useState(screen)
  const [open, setOpen] = useState(screen !== 'landing')
  const [projects, setProjects] = useState(() =>
    scenario === 'empty' ? [] : [workspace === 'folder' ? folderProject : gitProject]
  )
  const showCloneDetails = scenario === 'busy' || scenario === 'denied'
  const [url, setUrl] = useState(showCloneDetails ? 'https://example.invalid/atlas.git' : '')
  const [destination, setDestination] = useState(showCloneDetails ? '/projects' : '')
  const [hostId, setHostId] = useState<string | null>(buildHost.id)
  const [remotePath, setRemotePath] = useState('/srv/projects/atlas')
  const [connected, setConnected] = useState(scenario !== 'offline')
  const [groupName, setGroupName] = useState('Platform')
  const [createName, setCreateName] = useState('')
  const [createParent, setCreateParent] = useState('/projects')
  const [paths, setPaths] = useState(
    () =>
      new Set(
        screen === 'nested' && scenario === 'empty' ? [] : nestedScan.repos.map(({ path }) => path)
      )
  )
  const [scanning, setScanning] = useState(scenario === 'busy')
  const [cloneRejected, setCloneRejected] = useState(scenario === 'denied')
  const [install] = useState(() => () => {
    const restoreStore = seedWorkspaceStore(
      ['repos', 'preflightStatus', 'refreshPreflightStatus', 'openModal'],
      {
        repos: projects,
        preflightStatus: null,
        refreshPreflightStatus,
        openModal: (modal) => {
          if (modal === 'add-repo') {
            setStep('local')
            setOpen(true)
          } else if (modal === 'new-workspace-composer') {
            onOpenComposer()
          }
        }
      }
    )
    const restoreBridge = seedWorkspaceBridge({
      runtimeEnvironments: {
        async getStatus() {
          return {
            id: 'storybook-server',
            ok: false,
            error: { code: 'unavailable', message: 'The preview server is not connected.' }
          }
        },
        async call() {
          return {
            id: 'storybook-server',
            ok: false,
            error: { code: 'unavailable', message: 'The preview server is not connected.' }
          }
        }
      }
    })
    return () => {
      restoreBridge()
      restoreStore()
    }
  })
  const ready = useWorkspaceFixture(install)
  if (!ready) {
    return null
  }

  const finish = (): void => {
    setProjects([gitProject])
    useAppStore.setState({ repos: [gitProject] })
    setOpen(false)
  }

  return (
    <div className="relative min-h-[570px] bg-background text-foreground">
      {screen === 'landing' || !open ? <Landing /> : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          {step === 'local' ? (
            <AddRepoLocalStartStep
              repoCount={projects.length}
              isAdding={scanning}
              addProjectBusyLabel={scanning ? 'Scanning /projects/platform' : null}
              nestedScanInProgress={scanning}
              nestedScanId={scanning ? 'storybook-scan' : null}
              onBrowse={() => {
                setScanning(false)
                setStep('nested')
              }}
              onOpenCloneStep={() => setStep('clone')}
              onOpenCreateStep={() => setStep('create')}
              onOpenRemoteStep={() => setStep('ssh')}
              onStopNestedScan={() => setScanning(false)}
            />
          ) : step === 'create' ? (
            <CreateStep
              createName={createName}
              createParent={createParent}
              defaultParent="/projects"
              gitAvailability="available"
              createError={null}
              isCreating={false}
              onNameChange={setCreateName}
              onParentChange={setCreateParent}
              onPickParent={() => setCreateParent('/projects')}
              onCreate={finish}
            />
          ) : step === 'clone' ? (
            <CloneStep
              cloneUrl={url}
              cloneDestination={destination}
              cloneError={cloneRejected ? 'Permission denied for this repository.' : null}
              cloneProgress={scanning ? { phase: 'Receiving objects', percent: 48 } : null}
              isCloning={scanning}
              onUrlChange={(value) => {
                setUrl(value)
                setCloneRejected(false)
              }}
              onDestChange={setDestination}
              onPickDestination={() => setDestination('/projects')}
              onClone={finish}
            />
          ) : step === 'ssh' ? (
            <RemoteStep
              sshTargets={
                scenario === 'empty'
                  ? []
                  : [
                      {
                        ...buildHost,
                        state: {
                          targetId: buildHost.id,
                          status: connected ? 'connected' : 'disconnected',
                          error: null,
                          reconnectAttempt: 0
                        }
                      }
                    ]
              }
              selectedTargetId={hostId}
              remotePath={remotePath}
              remoteError={
                scenario === 'denied' ? 'Permission denied reading /srv/projects/atlas.' : null
              }
              isAddingRemote={scanning}
              onSelectTarget={setHostId}
              onRemotePathChange={setRemotePath}
              onConnectTarget={async () => setConnected(true)}
              onAdd={finish}
              server={{
                environmentId: 'storybook-server',
                label: 'Build server',
                onTargetsChanged: ignore
              }}
            />
          ) : step === 'nested' ? (
            <AddRepoNestedImportStep
              scan={nestedScan}
              groupName={groupName}
              selectedPaths={paths}
              isAdding={false}
              scanInProgress={scanning}
              onGroupNameChange={setGroupName}
              onSelectedPathsChange={setPaths}
              onStopScan={() => setScanning(false)}
              onImport={finish}
              onOpenAsFolder={finish}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}

const meta = {
  title: 'Workspaces/Add Project',
  tags: ['autodocs'],
  parameters: { docs: { story: { inline: false } } },
  args: { screen: 'local', scenario: 'default' },
  render(args, { globals }) {
    if (args.screen === 'local-confirm') {
      return <LocalConfirmationPreview />
    }
    const environment = storyEnvironment(globals)
    return (
      <WorkspaceEntry
        key={`${args.screen}:${args.scenario}:${environment.workspace}`}
        {...args}
        environment={environment}
      />
    )
  }
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

export const LandingEmpty: Story = {
  args: { screen: 'landing', scenario: 'empty' },
  async play({ canvas, canvasElement, userEvent }) {
    await waitFor(() => expect(canvas.getByText('Add a project to get started.')).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Add project' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByRole('dialog', { name: 'Add a project' })).toBeVisible())
  }
}

export const LandingWithProjects: Story = {
  args: { screen: 'landing' },
  async play({ canvas, userEvent }) {
    await waitFor(() =>
      expect(canvas.getByText('Select a workspace from the sidebar to begin.')).toBeVisible()
    )
    await userEvent.click(canvas.getByRole('button', { name: /Create (worktree|workspace)/ }))
    await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Project' })).toBeVisible())
  }
}

export const LocalFolder: Story = {
  args: { scenario: 'empty' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = await page.findByRole('dialog', { name: 'Add a project' })
    await userEvent.click(within(dialog).getByRole('button', { name: /^Browse folder/ }))
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: 'Import repositories from folder' })).toBeVisible()
    )
  }
}

export const LocalFolderPermissionDenied: Story = {
  args: { screen: 'local-confirm' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Add Project' }))
    await waitFor(() => expect(dialog.getByText('/projects/atlas')).toBeVisible())
    await userEvent.click(dialog.getByRole('button', { name: 'Add Project' }))
    await waitFor(() => expect(dialog.getByText(localPermissionMessage)).toBeVisible())
  }
}

export const CreateEmptyProject: Story = {
  args: { screen: 'create' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const name = await page.findByRole('textbox', { name: 'Name' })
    const create = page.getByRole('button', { name: 'Create project' })
    await expect(create).toBeDisabled()
    await userEvent.type(name, 'atlas')
    await expect(create).toBeEnabled()
  }
}

export const Clone: Story = {
  args: { screen: 'clone', scenario: 'empty' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const panel = await page.findByRole('dialog', { name: 'Clone from URL' })
    const dialog = within(panel)
    await expect(dialog.getByRole('button', { name: 'Clone' })).toBeDisabled()
    const url = dialog.getByPlaceholderText('https://github.com/user/repo.git')
    await userEvent.type(url, 'https://example.invalid/atlas.git')
    await userEvent.click(dialog.getByRole('button', { name: 'Choose folder' }))
    await expect(dialog.getByRole('button', { name: 'Clone' })).toBeEnabled()
    await userEvent.type(url, '{Enter}')
    await waitFor(() => expect(panel).not.toBeInTheDocument())
    await expect(page.getByText('Select a workspace from the sidebar to begin.')).toBeVisible()
  }
}

export const CloneInProgress: Story = {
  args: { screen: 'clone', scenario: 'busy' },
  async play({ canvasElement }) {
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(page.getByText('Receiving objects')).toBeVisible()
      await expect(page.getByText('48%')).toBeVisible()
    })
  }
}

export const ClonePermissionDenied: Story = {
  args: { screen: 'clone', scenario: 'denied' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.getByText('Permission denied for this repository.')).toBeVisible()
    )
    await userEvent.clear(page.getByPlaceholderText('https://github.com/user/repo.git'))
    await expect(page.queryByText('Permission denied for this repository.')).not.toBeInTheDocument()
    await expect(page.getByRole('button', { name: 'Clone' })).toBeDisabled()
  }
}

export const SshProject: Story = {
  args: { screen: 'ssh' },
  async play({ canvasElement }) {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByRole('button', { name: 'Add project on SSH host' })).toBeEnabled()
  }
}

export const SshDisconnected: Story = {
  args: { screen: 'ssh', scenario: 'offline' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const add = await page.findByRole('button', { name: 'Add project on SSH host' })
    await expect(add).toBeDisabled()
    await userEvent.click(page.getByRole('button', { name: 'Connect' }))
    await expect(add).toBeEnabled()
  }
}

export const SshPermissionDenied: Story = {
  args: { screen: 'ssh', scenario: 'denied' },
  async play({ canvasElement }) {
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.getByText('Permission denied reading /srv/projects/atlas.')).toBeVisible()
    )
  }
}

export const SshNoHosts: Story = {
  args: { screen: 'ssh', scenario: 'empty' },
  async play({ canvasElement }) {
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByText('Build server has no SSH hosts yet.')).toBeVisible())
  }
}

export const NestedImport: Story = {
  args: { screen: 'nested' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const name = await page.findByRole('textbox', { name: 'Group name' })
    await expect(name).toHaveValue('Platform')
    await userEvent.clear(name)
    await userEvent.type(name, 'Platform Services')
    await expect(name).toHaveValue('Platform Services')
  }
}

export const NestedScanInProgress: Story = {
  args: { screen: 'nested', scenario: 'busy' },
  async play({ canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const stop = await page.findByRole('button', { name: 'Stop scan' })
    const importGroup = page.getByRole('button', { name: 'Yes, import as group' })
    await expect(importGroup).toBeDisabled()
    await userEvent.click(stop)
    await expect(importGroup).toBeEnabled()
  }
}

export const NestedNothingSelected: Story = {
  args: { screen: 'nested', scenario: 'empty' },
  async play({ canvasElement }) {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByRole('button', { name: 'Open as Folder' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Yes, import as group' })).toBeDisabled()
  }
}
