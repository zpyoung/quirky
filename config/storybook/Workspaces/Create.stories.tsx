import { useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import NewWorkspaceComposerCard from '@/components/NewWorkspaceComposerCard'
import type { NewWorkspaceComposerCardProps } from '@/components/new-workspace/new-workspace-composer-card-props'
import type { NewWorkspaceProjectOption } from '@/lib/new-workspace-project-options'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  folderProject as folderRepo,
  gitProject as gitRepo,
  seedWorkspaceBridge,
  seedWorkspaceStore,
  useWorkspaceFixture
} from './workspace-data'

type Mode =
  | 'default'
  | 'folder'
  | 'linked'
  | 'empty'
  | 'picker'
  | 'base'
  | 'advanced'
  | 'invalid'
  | 'failed'
  | 'creating'
  | 'offline'
type Args = { mode: Mode }
const ignore = (): void => {}
const idle = async (): Promise<void> => {}
const projects = [gitRepo, folderRepo]
const options: NewWorkspaceProjectOption[] = projects.map((repo) => ({
  kind: 'project',
  id: repo.id,
  projectId: repo.id,
  badgeColor: repo.badgeColor,
  displayName: repo.displayName,
  detail: repo.path
}))
const noDetectedAgents = new Set<TuiAgent>()

function installComposerFixture(): () => void {
  const restoreStore = seedWorkspaceStore(
    [
      'repos',
      'persistedUIReady',
      'refreshPreflightStatus',
      'checkLinearConnection',
      'updateRepo',
      'updateSettings'
    ],
    {
      repos: projects,
      persistedUIReady: false,
      refreshPreflightStatus: idle,
      checkLinearConnection: idle,
      updateRepo: async () => false,
      updateSettings: idle
    }
  )
  const restoreBridge = seedWorkspaceBridge({
    runtime: {
      async call({ method, params }) {
        const query = typeof params === 'object' && params && 'query' in params ? params.query : ''
        const refs = ['origin/main', 'origin/release/2.4'].filter(
          (ref) => typeof query !== 'string' || ref.includes(query)
        )
        if (method === 'linear.status') {
          return {
            id: 'storybook-linear',
            ok: true,
            result: { connected: false, viewer: null },
            _meta: { runtimeId: 'storybook-local' }
          }
        }
        if (method === 'repo.baseRefDefault' || method === 'repo.searchRefs') {
          return {
            id: 'storybook-refs',
            ok: true,
            result:
              method === 'repo.baseRefDefault'
                ? { defaultBaseRef: 'origin/main', remoteCount: 1 }
                : { refs },
            _meta: { runtimeId: 'storybook-local' }
          }
        }
        return {
          id: 'storybook-refs',
          ok: false,
          error: { code: 'unsupported', message: 'Unavailable in this preview.' }
        }
      }
    }
  })
  return () => {
    restoreBridge()
    restoreStore()
  }
}

export function ComposerPreview({ mode, environment }: Args & { environment: StoryEnvironment }) {
  const ready = useWorkspaceFixture(installComposerFixture)
  const composerRef = useRef<HTMLDivElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const noProjects = mode === 'empty' || (mode === 'default' && environment.data === 'empty')
  const [projectId, setProjectId] = useState(() => {
    if (noProjects || mode === 'picker' || mode === 'invalid') {
      return ''
    }
    return mode === 'folder' || (mode === 'default' && environment.workspace === 'folder')
      ? folderRepo.id
      : gitRepo.id
  })
  const repo = projects.find(({ id }) => id === projectId)
  const folder = repo?.kind === 'folder'
  const [name, setName] = useState(mode === 'advanced' ? 'Release notes' : '')
  const [branchName, setBranchName] = useState<string>()
  const [baseBranch, setBaseBranch] = useState<string | undefined>(
    mode === 'base' ? 'origin/release/2.4' : undefined
  )
  const [note, setNote] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(mode === 'advanced')
  const [setupDecision, setSetupDecision] = useState<'run' | 'skip' | null>(null)
  const [setupPolicy, setSetupPolicy] =
    useState<NewWorkspaceComposerCardProps['setupAgentStartupPolicy']>('start-immediately')
  const showSetup = mode === 'advanced' && !folder
  const [agent, setAgent] = useState<TuiAgent | null>(null)
  const [selection, setSelection] = useState<NewWorkspaceComposerCardProps['smartNameSelection']>(
    mode === 'linked' ? { kind: 'github-pr', label: '#184 Improve sync diagnostics' } : null
  )
  const [failed, setFailed] = useState(mode === 'failed')
  const [creating, setCreating] = useState(mode === 'creating')
  const needsConnection =
    mode === 'offline' || (mode === 'default' && environment.connection === 'offline')
  const [connected, setConnected] = useState(!needsConnection)
  if (!ready) {
    return null
  }

  return (
    <div className="mx-auto max-w-lg rounded-lg border border-border bg-background p-5 text-foreground">
      <NewWorkspaceComposerCard
        composerRef={composerRef}
        nameInputRef={nameInputRef}
        quickAgent={agent}
        onQuickAgentChange={setAgent}
        eligibleRepos={noProjects ? [] : projects}
        selectedRepo={repo ?? null}
        repoId={projectId}
        projectOptions={noProjects ? [] : options}
        selectedProjectId={projectId || null}
        selectedRepoIsGit={repo?.kind === 'git'}
        onRepoChange={setProjectId}
        onProjectChange={setProjectId}
        repoBackedSourcesDisabled
        allowSmartNameAddProject={false}
        showAddProjectButton={false}
        onAddProjectOverride={ignore}
        primaryActionLabel={folder ? 'Create Workspace' : 'Create Worktree'}
        name={name}
        onNameValueChange={setName}
        branchNameOverride={branchName}
        onBranchNameOverrideChange={setBranchName}
        baseBranch={baseBranch}
        onBaseBranchChange={setBaseBranch}
        onSmartGitHubItemSelect={(item) =>
          setSelection({ kind: 'github-issue', label: item.title })
        }
        onSmartGitLabItemSelect={(item) =>
          setSelection({ kind: 'gitlab-issue', label: item.title })
        }
        onSmartBranchSelect={(ref) => setSelection({ kind: 'branch', label: ref })}
        onSmartLinearIssueSelect={(issue) => setSelection({ kind: 'linear', label: issue.title })}
        smartNameSelection={selection}
        onClearSmartNameSelection={() => setSelection(null)}
        canReuseSelectedBranch={false}
        reuseSelectedBranch={false}
        onReuseSelectedBranchChange={ignore}
        forkPushWarning={null}
        detectedAgentIds={noDetectedAgents}
        onOpenAgentSettings={ignore}
        advancedOpen={advancedOpen}
        onToggleAdvanced={() => setAdvancedOpen(!advancedOpen)}
        createDisabled={!repo || creating || !connected || (showSetup && setupDecision === null)}
        projectError={
          mode === 'invalid' && !repo ? 'Choose a project before creating a workspace.' : null
        }
        creating={creating}
        onCreate={() => {
          setFailed(false)
          setCreating(true)
        }}
        note={note}
        onNoteChange={setNote}
        setupConfig={showSetup ? { source: 'yaml', command: 'pnpm install', kind: 'setup' } : null}
        requiresExplicitSetupChoice={showSetup}
        setupDecision={setupDecision}
        onSetupDecisionChange={setSetupDecision}
        setupAgentStartupPolicy={setupPolicy}
        onSetupAgentStartupPolicyChange={setSetupPolicy}
        shouldWaitForSetupCheck={false}
        resolvedSetupDecision={setupDecision}
        createError={
          failed
            ? {
                title: 'Could not create worktree',
                message: 'The branch already exists.',
                help: 'Choose a different branch name.'
              }
            : null
        }
        selectedRepoConnectionId={needsConnection ? 'storybook-ssh' : null}
        selectedRepoSshStatus={needsConnection ? (connected ? 'connected' : 'disconnected') : null}
        selectedRepoRequiresConnection={!connected}
        selectedRepoConnectInProgress={false}
        onConnectSelectedRepo={async () => setConnected(true)}
        canUseSparseCheckout={false}
        sparsePresets={[]}
        sparseSelectedPresetId={null}
        onSparseSelectPreset={ignore}
      />
    </div>
  )
}

const meta = {
  title: 'Workspaces/Create',
  tags: ['autodocs'],
  excludeStories: ['ComposerPreview'],
  parameters: { docs: { story: { inline: false } } },
  args: { mode: 'default' },
  render(args, { globals }) {
    const environment = storyEnvironment(globals)
    return (
      <ComposerPreview
        key={`${args.mode}:${environment.workspace}:${environment.data}:${environment.connection}`}
        {...args}
        environment={environment}
      />
    )
  }
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

export const GitProject: Story = {
  globals: { workspace: 'worktree', data: 'typical', connection: 'local' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: /Create Worktree/ })).toBeEnabled()
    await expect(canvas.getByRole('combobox', { name: 'Branch from' })).toHaveTextContent(
      'origin/main'
    )
  }
}

export const FolderProject: Story = {
  args: { mode: 'folder' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: /Create Workspace/ })).toBeEnabled()
    await expect(canvas.queryByRole('combobox', { name: 'Branch from' })).not.toBeInTheDocument()
  }
}

export const LinkedPullRequest: Story = {
  args: { mode: 'linked' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('#184 Improve sync diagnostics')).toBeVisible()
    await expect(canvas.queryByRole('combobox', { name: 'Branch from' })).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear selected source' }))
    await expect(canvas.getByRole('combobox', { name: 'Branch from' })).toBeVisible()
  }
}

export const NoProjects: Story = {
  args: { mode: 'empty' },
  async play({ canvas }) {
    await expect(
      await canvas.findByText('Add a project before creating a workspace.')
    ).toBeVisible()
    await expect(canvas.getByRole('button', { name: /Create Worktree/ })).toBeDisabled()
  }
}

export const ProjectRequired: Story = {
  args: { mode: 'invalid' },
  async play({ canvas }) {
    await expect(
      await canvas.findByText('Choose a project before creating a workspace.')
    ).toBeVisible()
    await expect(canvas.getByRole('button', { name: /Create Worktree/ })).toBeDisabled()
  }
}

export const ProjectPicker: Story = {
  args: { mode: 'picker' },
  async play({ canvas, userEvent }) {
    const project = await canvas.findByPlaceholderText('Choose project')
    await userEvent.type(project, 'Atlas')
    await userEvent.keyboard('{Escape}')
    await expect(project).toHaveValue('')
    await userEvent.type(project, 'Field Notes')
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByRole('button', { name: /Create Workspace/ })).toBeEnabled()
  }
}

export const BaseBranch: Story = {
  args: { mode: 'base' },
  async play({ canvas, canvasElement, userEvent }) {
    const picker = await canvas.findByRole('combobox', { name: 'Branch from' })
    await expect(picker).toHaveTextContent('origin/release/2.4')
    await userEvent.click(picker)
    const page = within(canvasElement.ownerDocument.body)
    const search = 'Search repo branches...'
    const selectBranch = async (name: string): Promise<void> => {
      const input = page.getByPlaceholderText(search)
      const option = await waitFor(async () => {
        const row = page.getByRole('option', { name })
        await expect(row).toBeVisible()
        return row
      })
      await userEvent.click(option)
      await waitFor(() => expect(input).not.toBeInTheDocument())
    }
    await selectBranch('origin/main (default)')
    await expect(picker).toHaveTextContent('origin/main')
    await userEvent.click(picker)
    await userEvent.type(await page.findByPlaceholderText(search), 'release')
    await selectBranch('origin/release/2.4')
    await expect(picker).toHaveTextContent('origin/release/2.4')
  }
}

export const Advanced: Story = {
  args: { mode: 'advanced' },
  async play({ canvas, userEvent }) {
    const note = await waitFor(async () => {
      const field = canvas.getByPlaceholderText('Write a note')
      await expect(field).toBeVisible()
      return field
    })
    await userEvent.type(note, 'Review the rollout checklist.')
    await userEvent.click(canvas.getByRole('button', { name: 'Advanced' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Advanced' }))
    await expect(note).toHaveValue('Review the rollout checklist.')
    const create = canvas.getByRole('button', { name: /Create Worktree/ })
    await expect(create).toBeDisabled()
    const skip = await waitFor(async () => {
      const button = canvas.getByRole('button', { name: 'Skip for now' })
      await expect(button).toBeVisible()
      return button
    })
    await userEvent.click(skip)
    await expect(create).toBeEnabled()
  }
}

export const CreationRejected: Story = {
  args: { mode: 'failed' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('alert')).toHaveTextContent('The branch already exists.')
  }
}

export const Submitting: Story = {
  args: { mode: 'creating' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: /Create Worktree/ })).toBeDisabled()
  }
}

export const ConnectionRequired: Story = {
  args: { mode: 'offline' },
  async play({ canvas, userEvent }) {
    const create = await canvas.findByRole('button', { name: /Create Worktree/ })
    await expect(create).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }))
    await expect(create).toBeEnabled()
  }
}
