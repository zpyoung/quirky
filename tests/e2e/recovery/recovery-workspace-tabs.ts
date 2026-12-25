import type { FileReferencesPort } from '../../../src/main/plugins/plugin-file-references'
import type { WorkspaceTabsPort } from '../../../src/main/plugins/plugin-workspace-tabs'
import {
  workspaceTabsOwner,
  type FindOrOpenPage
} from '../../../src/main/plugins/plugin-workspace-tabs-owner'
import { workspaceTabLayout } from '../../../src/main/plugins/workspace-tab-layout.test-support'
import {
  addWorkspace,
  leaf
} from '../../../src/shared/workspace-layout/workspace-layout-session.test-fixture'
import type { ExitBoundaries } from './exit-boundaries'
import { FOLDER_PROJECT, GIT_WORKTREE } from './recovery-projects'

/**
 * The real owner of workspace tabs over the real layout rules. Only what a window or a shell would
 * do is replaced, by counters. The layout is saved on disk in the app and a window lives as long as
 * the app does here, so both outlive every simulated restart.
 */
export class RecoveryWorkspaceTabs {
  /** Shells that were started. One that was asked for again and found isn't counted. */
  shells = 0
  private readonly tabs = workspaceTabLayout()
  /** The page of each browser tab, by the ID it was opened with. */
  private readonly pages = new Map<string, string>()

  constructor(private readonly boundaries: ExitBoundaries) {
    // A workspace that was opened before, so its default tabs are in place.
    for (const [index, key] of [FOLDER_PROJECT, GIT_WORKTREE].entries()) {
      addWorkspace(this.tabs.layout.session, key, [
        { id: `group-${index}`, tabs: [{ id: `shell-${index}`, leaves: [[leaf(index + 1)]] }] }
      ])
    }
  }

  /** The owner in a new host process. */
  restart({ resolveWorkspace }: Pick<FileReferencesPort, 'resolveWorkspace'>): WorkspaceTabsPort {
    const { runtime } = this.tabs
    return workspaceTabsOwner(
      {
        ...runtime,
        openEditorTabInBackground: async (...asked) => {
          const opened = await runtime.openEditorTabInBackground(...asked)
          await this.boundaries.cross('workspace.openTab performed')
          return opened
        },
        createTerminal: async (...asked) => {
          const created = await runtime.createTerminal(...asked)
          this.shells += created.isReattach ? 0 : 1
          await this.boundaries.cross('workspace.createTerminal performed')
          return created
        }
      },
      resolveWorkspace,
      { page: this.page }
    )
  }

  /** Finds a page by its tab or its address, as the window does. */
  private readonly page: FindOrOpenPage = async ({ url, browserPageId, create }) => {
    const own = browserPageId && this.pages.get(browserPageId)
    if (own || [...this.pages.values()].includes(url)) {
      return own && own !== url ? 'elsewhere' : 'reused'
    }
    if (!create || !browserPageId) {
      return 'none'
    }
    this.pages.set(browserPageId, url)
    await this.boundaries.cross('workspace.openTab performed')
    return 'opened'
  }

  /** What the presets opened in a workspace: its file tabs, and every page. */
  opened(workspaceKey: string): { files: number; pages: number } {
    const records = this.tabs.runtime.workspaceTabRecords(workspaceKey)
    const tabs = records?.layout.workspaces[workspaceKey]?.tabs ?? []
    return { files: tabs.filter(({ kind }) => kind === 'editor').length, pages: this.pages.size }
  }
}
