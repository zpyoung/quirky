import type { FileReference } from '../../shared/plugins/file-references'
import {
  workspaceTabsFindParams,
  workspaceTabsFindResult,
  workspaceTabsOpenParams,
  workspaceTabsOpenResult,
  workspaceTabsStartTerminalParams,
  workspaceTabsStartTerminalResult,
  type WorkspaceTabsFindResult,
  type WorkspaceTabsOpenResult,
  type WorkspaceTabsStartTerminalResult,
  type WorkspaceTabUnavailable
} from '../../shared/plugins/workspace-tabs'
import { deterministicAgentSessionUuid } from '../runtime/runtime-agent-launch-resolution'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { inspectAll, type FileReferencesPort, type Inspected } from './plugin-file-references'
import { ProjectSourceAccess } from './plugin-project-source-access'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'

export type WorkspaceTabsMethod =
  | 'workspaceTabs.find'
  | 'workspaceTabs.open'
  | 'workspaceTabs.startTerminal'

/** Where a file is. It never leaves this host. */
export type WorkspaceFile = { path: string; absolutePath: string }
export type TabToOpen = { kind: 'file'; file: WorkspaceFile } | { kind: 'page'; url: string }
export type TerminalPane = { tabId: string; leafId: string }
/** What to look for, with the tab the operation itself would have made. */
export type TabToFind =
  /** No file when nothing of that name is in the workspace now. */
  | { kind: 'file'; file: WorkspaceFile | null; tabId?: string }
  | { kind: 'page'; url: string; tabId?: string }
  | { kind: 'terminal'; pane?: TerminalPane }

/** The tabs of the workspaces on this host. A workspace is named as the plugin names it. */
export type WorkspaceTabsPort = {
  find: (workspaceId: string, items: TabToFind[]) => Promise<WorkspaceTabsFindResult>
  /** Calls `prepare` when it is this open's turn, so what it checks still holds. */
  open: (
    workspaceId: string,
    tabId: string,
    prepare: () => Promise<TabToOpen | WorkspaceTabUnavailable>
  ) => Promise<WorkspaceTabsOpenResult>
  startTerminal: (
    workspaceId: string,
    pane: TerminalPane,
    title: string,
    prepare: () => Promise<void>
  ) => Promise<WorkspaceTabsStartTerminalResult>
}

/** Finds and opens tabs for plugins that never learn a tab's ID, a path or what a page shows. */
export class PluginWorkspaceTabs {
  private readonly access: ProjectSourceAccess

  constructor(
    catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: {
      workspaceTabs?: WorkspaceTabsPort
      fileReferences?: FileReferencesPort
      projectGrants?: ProjectGrantsSource
    } = {}
  ) {
    this.access = new ProjectSourceAccess('workspaceTabs', catalog, deps.projectGrants)
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: WorkspaceTabsMethod,
    input: unknown,
    check: () => void
  ) {
    const { workspaceTabs: tabs, fileReferences: files } = this.deps
    if (!tabs || !files) {
      throw new Error('unsupported_contract')
    }
    const authorize = ({ projectKey, workspaceId }: Scope) =>
      this.access.authorize(plugin, projectKey, workspaceId, check)
    switch (method) {
      case 'workspaceTabs.find': {
        const { items, ...scope } = workspaceTabsFindParams.parse(input)
        await authorize(scope)
        const references = items.flatMap(({ item }) =>
          item.kind === 'file' ? [item.reference] : []
        )
        const inspected = await inspectFiles(files, plugin, scope, references)
        const foundFiles = new Map(
          references.map((reference, index) => [reference, fileAt(inspected[index]!)])
        )
        const wanted = items.map(({ item, operationId }): TabToFind => {
          const idOf = (kind: TabKind) =>
            operationId === undefined ? undefined : tabIdFor(plugin, scope, kind, operationId)
          switch (item.kind) {
            case 'file': {
              const found = foundFiles.get(item.reference)
              const file = found && 'path' in found ? found : null
              return { kind: 'file', file, tabId: idOf('file') }
            }
            case 'page':
              return { ...item, tabId: idOf('page') }
            case 'terminal':
              return {
                kind: 'terminal',
                pane: operationId === undefined ? undefined : paneFor(plugin, scope, operationId)
              }
          }
        })
        const found = await tabs.find(scope.workspaceId, wanted)
        await authorize(scope)
        return workspaceTabsFindResult.parse(found)
      }
      case 'workspaceTabs.open': {
        const { item, operationId, ...scope } = workspaceTabsOpenParams.parse(input)
        await authorize(scope)
        const tabId = tabIdFor(plugin, scope, item.kind, operationId)
        const opened = await tabs.open(scope.workspaceId, tabId, async () => {
          if (item.kind === 'page') {
            await authorize(scope)
            return item
          }
          const [inspected] = await inspectFiles(files, plugin, scope, [item.reference])
          await authorize(scope)
          const file = fileAt(inspected!)
          return 'path' in file ? { kind: 'file', file } : file
        })
        await authorize(scope)
        return workspaceTabsOpenResult.parse(opened)
      }
      case 'workspaceTabs.startTerminal': {
        const { title, operationId, ...scope } = workspaceTabsStartTerminalParams.parse(input)
        await authorize(scope)
        const started = await tabs.startTerminal(
          scope.workspaceId,
          paneFor(plugin, scope, operationId),
          title,
          () => authorize(scope)
        )
        await authorize(scope)
        return workspaceTabsStartTerminalResult.parse(started)
      }
    }
  }

  revokePlugin(_pluginKey: string): void {}
}

type Scope = { projectKey: string; workspaceId: string }
type TabKind = 'file' | 'page' | 'terminal' | 'pane'

/** The same operation always names the same tab, so the host needs no record of what it opened. */
function tabIdFor(
  { pluginKey }: ValidDiscoveredPlugin,
  { projectKey, workspaceId }: Scope,
  kind: TabKind,
  operationId: string
): string {
  return deterministicAgentSessionUuid(
    ['workspace-tabs', kind, pluginKey, projectKey, workspaceId, operationId].join('\0')
  )
}

const paneFor = (plugin: ValidDiscoveredPlugin, scope: Scope, operationId: string) => ({
  tabId: tabIdFor(plugin, scope, 'terminal', operationId),
  leafId: tabIdFor(plugin, scope, 'pane', operationId)
})

/** Only in the chosen workspace. Saved lines don't matter: a file opens even when they changed. */
function inspectFiles(
  files: FileReferencesPort,
  { pluginKey }: ValidDiscoveredPlugin,
  { projectKey, workspaceId }: Scope,
  references: FileReference[]
): Promise<Inspected[]> {
  return inspectAll(
    files,
    { pluginKey, projectKey, workspaceIds: [workspaceId] },
    references.map(({ place, known }) => ({ place, known, item: 'file' }))
  )
}

function fileAt({ result, at }: Inspected): WorkspaceFile | WorkspaceTabUnavailable {
  const { state, reason } = result
  if (at && at.workspaceId === undefined) {
    return { status: 'unavailable', reason: 'outside' }
  }
  if (at && reason !== 'replaced') {
    return { path: at.path, absolutePath: at.absolutePath }
  }
  return {
    status: 'unavailable',
    reason:
      reason === 'replaced' || reason === 'outside' || reason === 'remote'
        ? reason
        : state === 'offline' || state === 'ambiguous'
          ? state
          : 'missing'
  }
}
