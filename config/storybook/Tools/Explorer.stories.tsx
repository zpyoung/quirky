import { useCallback } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import FileExplorer from '@/components/right-sidebar/FileExplorer'
import { DockPanelVisibility } from '@/components/right-sidebar/dock-panel-visibility'
import { storyEnvironment } from '../environment'
import {
  explorerWorkspace,
  fileEntry,
  installToolApi,
  installToolState,
  useToolFixture,
  workspacePath
} from './file-data'

type ExplorerArgs = {
  workspace?: 'worktree' | 'folder' | 'none'
  listing?: 'typical' | 'empty' | 'busy' | 'denied'
  sparse?: boolean
}

function ExplorerFixture({
  workspace = 'worktree',
  listing = 'typical',
  sparse = false
}: ExplorerArgs) {
  const setup = useCallback(() => {
    let failed = false
    const folders = new Map([
      [
        workspacePath,
        [
          fileEntry('src', true),
          fileEntry('docs', true),
          fileEntry('.editorconfig'),
          fileEntry('README.md')
        ]
      ],
      [`${workspacePath}/src`, [fileEntry('router.ts')]],
      [`${workspacePath}/docs`, [fileEntry('handbook.md')]]
    ])
    const restoreApi = installToolApi({
      fs: {
        readDir: async ({ dirPath }) => {
          if (listing === 'busy') {
            return new Promise<never>(() => {})
          }
          if (listing === 'denied' && !failed) {
            failed = true
            throw new Error('Permission denied')
          }
          return listing === 'empty' ? [] : (folders.get(dirPath) ?? [])
        },
        onFsChanged: () => () => {}
      },
      runtime: {
        call: async ({ method, params }) => {
          const files = ['README.md', 'src/router.ts', 'docs/handbook.md', '.editorconfig']
          if (method === 'files.listAll') {
            return { id: method, ok: true, result: files, _meta: { runtimeId: 'storybook' } }
          }
          if (method === 'files.search') {
            const matched =
              typeof params === 'object' &&
              params !== null &&
              'query' in params &&
              typeof params.query === 'string' &&
              'configure routing'.includes(params.query.toLowerCase()) &&
              (!('includePattern' in params) ||
                !params.includePattern ||
                params.includePattern === '*.md')
            const result = {
              files: matched
                ? [
                    {
                      filePath: `${workspacePath}/README.md`,
                      relativePath: 'README.md',
                      matches: [
                        { line: 3, column: 1, matchLength: 9, lineContent: 'configure routing' }
                      ]
                    }
                  ]
                : [],
              totalMatches: matched ? 1 : 0,
              truncated: false
            }
            return { id: method, ok: true, result, _meta: { runtimeId: 'storybook' } }
          }
          return {
            id: method,
            ok: false,
            error: { code: 'method_not_found', message: `No fixture for ${method}` }
          }
        }
      }
    })
    const seed = explorerWorkspace(workspace, sparse)
    const worktrees = seed.worktreesByRepo['story-atlas']
    const restoreState = installToolState({
      ...seed,
      worktreesByRepo: seed.activeRepoId && worktrees ? { [seed.activeRepoId]: worktrees } : {}
    })
    return () => {
      restoreState()
      restoreApi()
    }
  }, [workspace, listing, sparse])
  const ready = useToolFixture(setup)
  return (
    <div className="flex h-[540px] w-full max-w-sm flex-col border border-border bg-sidebar text-foreground">
      {ready && (
        <DockPanelVisibility.Provider value={true}>
          <FileExplorer />
        </DockPanelVisibility.Provider>
      )}
    </div>
  )
}

const meta = {
  title: 'Tools/Explorer',
  component: ExplorerFixture,
  render: (args, { globals }) => {
    const environment = storyEnvironment(globals)
    const workspace = args.workspace ?? environment.workspace
    const listing =
      args.listing ??
      (environment.data === 'empty' ? 'empty' : environment.data === 'error' ? 'denied' : 'typical')
    return (
      <ExplorerFixture
        key={`${workspace}:${listing}:${args.sparse}`}
        {...args}
        workspace={workspace}
        listing={listing}
      />
    )
  }
} satisfies Meta<ExplorerArgs>
export default meta

type Story = StoryObj<typeof meta>

export const RepositoryTree: Story = {
  args: { workspace: 'worktree', listing: 'typical' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByText('src'))
    await expect(await canvas.findByText('router.ts')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse All' }))
    await expect(canvas.queryByText('router.ts')).not.toBeInTheDocument()
    await expect(canvas.getByText('README.md')).toBeVisible()
  }
}

export const FolderWorkspace: Story = {
  args: { workspace: 'folder', listing: 'typical' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('README.md')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Explorer root' })).not.toBeInTheDocument()
  }
}

export const SparseRepository: Story = {
  args: { workspace: 'worktree', listing: 'typical', sparse: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByRole('button', { name: 'Explorer root' }))
    await waitFor(() => expect(page.getByRole('menuitemradio', { name: 'docs' })).toBeVisible())
    const docs = page.getByRole('menuitemradio', { name: 'docs' })
    await userEvent.click(docs)
    await waitFor(() => expect(docs).not.toBeInTheDocument())
    await expect(await canvas.findByText('handbook.md')).toBeVisible()
    await userEvent.click(await canvas.findByRole('button', { name: 'Repository root' }))
    await expect(await canvas.findByText('README.md')).toBeVisible()
  }
}

export const DotfilesFilter: Story = {
  args: { listing: 'typical' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await canvas.findByText('.editorconfig')).toBeVisible()
    const actions = canvas.getByRole('button', { name: 'More Explorer Actions' })
    const toggleDotfiles = async (checked: boolean) => {
      await userEvent.click(actions)
      const item = { name: /^Show Dotfiles(?: |$)/, checked }
      await waitFor(() => expect(page.getByRole('menuitemcheckbox', item)).toBeVisible())
      const checkbox = page.getByRole('menuitemcheckbox', item)
      await userEvent.click(checkbox)
      await waitFor(() => expect(checkbox).not.toBeInTheDocument())
    }
    await toggleDotfiles(true)
    await expect(canvas.queryByText('.editorconfig')).not.toBeInTheDocument()
    await toggleDotfiles(false)
    await expect(await canvas.findByText('.editorconfig')).toBeVisible()
  }
}

export const FileNameSearch: Story = {
  args: { listing: 'typical' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Search files' }))
    const query = await canvas.findByRole('combobox', { name: 'Search files' })
    await userEvent.type(query, 'router')
    await expect(await canvas.findByRole('option', { name: /^router ?\.ts src$/ })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(query).toHaveValue('')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(query).not.toBeInTheDocument())
  }
}

export const SearchWithIncludeFilter: Story = {
  args: { listing: 'typical' },
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole('button', { name: 'Search files' })
    await userEvent.click(toggle)
    const query = await canvas.findByRole('combobox', { name: 'Search files' })
    await userEvent.type(query, 'configure')
    await userEvent.click(await canvas.findByText('Search text for "configure"'))
    const match = { name: 'Line 3: configure routing' }
    await expect(await canvas.findByRole('option', match)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Toggle search details' }))
    const include = await canvas.findByRole('textbox', { name: 'files to include' })
    await userEvent.type(include, '*.ts')
    await waitFor(() =>
      expect(
        canvas.getByText('No results', { selector: '[data-combined-search-results] *' })
      ).toBeVisible()
    )
    await expect(canvas.queryByRole('option', match)).not.toBeInTheDocument()
    await userEvent.clear(include)
    await userEvent.type(include, '*.md')
    await expect(await canvas.findByRole('option', match)).toBeVisible()
    await userEvent.click(query)
    await userEvent.keyboard('{Escape}')
    await expect(query).toHaveValue('')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(query).not.toBeInTheDocument())
    await expect(await canvas.findByText('README.md')).toBeVisible()
  }
}

export const EmptyWorkspace: Story = {
  args: { listing: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No files in this workspace')).toBeVisible()
  }
}

export const PermissionDenied: Story = {
  args: { listing: 'denied' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/Could not load files.*Permission denied/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('README.md')).toBeVisible()
  }
}

export const LoadingTree: Story = {
  args: { listing: 'busy' },
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('button', { name: 'Search files' })).toBeVisible()
    await waitFor(() => expect(canvasElement.querySelector('.animate-spin')).toBeVisible())
  }
}

export const NoWorkspaceSelected: Story = {
  args: { workspace: 'none' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Select a workspace to browse files')).toBeVisible()
  }
}
