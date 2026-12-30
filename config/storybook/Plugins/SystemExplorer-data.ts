import type { PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { commandsInvokeParams } from '../../../src/shared/plugins/plugin-host-api'
import { pluginPanelTabKey } from '../../../src/shared/plugins/plugin-tab-key'
import type { StoryEnvironment } from '../environment'
import {
  approvalId,
  citation,
  comparisonId,
  comparisonRoot,
  createExplorerRunCommands,
  handler,
  hasRun,
  indexFor,
  isComparison,
  objectiveId,
  site,
  start
} from './SystemExplorer-runs'

export type ExplorerScreen =
  | 'noIndex'
  | 'refresh'
  | 'refreshFailure'
  | 'picker'
  | 'search'
  | 'emptySearch'
  | 'diagram'
  | 'path'
  | 'failure'
  | 'requirements'
  | 'source'
  | 'changedSource'
  | 'recordedRuns'
  | 'recordedPath'
  | 'recordedRunBuildMismatch'
  | 'comparison'
  | 'comparisonEmpty'
  | 'comparisonUnavailable'
  | 'offline'
  | 'noAccess'
  | 'workspace'

export const projectKey = 'folder:/storybook/catalog'
export const entryWorkspace = 'folder:/storybook/catalog-sandbox'
const worktree = 'worktree:catalog::/storybook/catalog-main'
const branch = 'worktree:catalog::/storybook/catalog-staging'
const pluginKey = 'quirky.code-intelligence'
export const explorerGeneration = 'storybook-explorer'
export const explorerTabKey = pluginPanelTabKey(pluginKey, 'explorer')

export const explorerPlugin: PluginHostListEntry = {
  pluginKey,
  consentFingerprint: null,
  name: 'Code Intelligence',
  version: '1.0.0',
  publisher: 'Quirky',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  generation: explorerGeneration,
  official: true,
  bundled: true,
  capabilities: [],
  projectScopes: [projectKey, entryWorkspace],
  panels: [{ id: 'explorer', title: 'System Explorer', location: 'main', tabKey: explorerTabKey }],
  slots: [
    {
      id: 'explorer-workspace',
      location: 'workspace',
      when: 'workspace',
      icon: 'layers',
      title: 'System Explorer',
      command: 'slot.open',
      panel: 'explorer'
    }
  ],
  commands: [],
  hasWorker: true,
  restarts: 0
}

const group = { kind: 'subsystem', name: 'src/catalog' }
const capability = {
  id: 'catalog-list',
  group,
  ...start,
  start,
  literal: true,
  provider: null,
  version: null,
  path: handler.path,
  symbol: handler.symbol,
  line: site.line,
  answers: 1,
  entry: site.surface,
  usedFrom: ['desktop-renderer']
}
const second = {
  ...capability,
  id: 'catalog-save',
  name: 'catalog:save',
  symbol: 'saveProduct',
  start: { ...start, name: 'catalog:save' }
}
const query = { text: '', transport: null, affected: null, entry: null, direction: null }
const root = `${group.kind}:${group.name}`
const contract = `${root}/${capability.id}`
const handlerId = `${contract}/handler:${JSON.stringify(handler)}`
const sourceId = `${handlerId}/at:${citation.path}:${citation.range[0]}:${citation.range[2]}`

export function explorerRestore(screen: ExplorerScreen, key: string) {
  const comparison = isComparison(screen)
  const run = hasRun(screen)
  if (
    !comparison &&
    !run &&
    ![
      'search',
      'emptySearch',
      'diagram',
      'path',
      'failure',
      'requirements',
      'source',
      'changedSource'
    ].includes(screen)
  ) {
    return null
  }
  const path = screen === 'path' || screen === 'diagram'
  const source = screen === 'source' || screen === 'changedSource'
  const atHandler = run || screen === 'failure'
  const text =
    screen === 'search' ? 'catalog:list' : screen === 'emptySearch' ? 'no-such-capability' : ''
  return {
    key,
    query: { ...query, text },
    question: text,
    contextId: comparison ? comparisonId : null,
    mode: screen === 'diagram' ? 'diagram' : 'list',
    count: 0,
    open: comparison
      ? screen === 'comparison'
        ? [comparisonRoot]
        : []
      : path || source || atHandler
        ? [root, contract, handlerId, ...(path ? [`${handlerId}/leads_to`] : [])]
        : [root],
    selected:
      screen === 'comparison'
        ? comparisonRoot
        : source
          ? sourceId
          : path
            ? `${handlerId}/leads_to/step:read-products`
            : atHandler
              ? handlerId
              : null,
    observed:
      screen === 'recordedPath' || screen === 'recordedRunBuildMismatch'
        ? { approvalId, start: handler, name: handler.symbol, files: [] }
        : null,
    failure:
      screen === 'failure'
        ? { name: handler.symbol, start: handler, target: handler, depth: 4, fault: 'rejection' }
        : null,
    requirements:
      screen === 'requirements' ? { chosen: objectiveId, show: 'attention', opened: [] } : null
  }
}

export function createExplorerData(
  environment: StoryEnvironment,
  screen: ExplorerScreen,
  target?: PanelSlotTarget
) {
  const project = environment.workspace === 'folder' || target ? projectKey : 'project:catalog'
  const primary = project === projectKey ? projectKey : worktree
  const primaryIndex = indexFor(primary, 'working', 2)
  const invokeRunCommand = createExplorerRunCommands(
    screen,
    project,
    primaryIndex,
    project === projectKey
  )
  const workspaces = [primary, ...(project === projectKey ? [] : [branch]), entryWorkspace]
  let indexes = screen === 'noIndex' || screen === 'refreshFailure' ? [] : [primaryIndex]
  if (screen === 'picker' && project !== projectKey) {
    indexes.push(indexFor(primary, 'head', 1), indexFor(branch, 'working', 1))
  }
  if (target) {
    indexes.push(indexFor(entryWorkspace, 'working', 1))
  }
  let refreshCalls = 0
  let projectCalls = 0

  function invoke(id: string, args: unknown): unknown {
    const input = args && typeof args === 'object' ? args : {}
    switch (id) {
      case 'explorer.projects':
        return {
          projects:
            screen === 'noAccess'
              ? []
              : [
                  { key: project, label: 'Product catalog' },
                  ...(target ? [{ key: entryWorkspace, label: 'Catalog sandbox' }] : [])
                ]
        }
      case 'explorer.indexes':
        return { status: 'ok', workspaces, indexes, kept: true }
      case 'explorer.check':
        return { status: screen === 'refresh' && refreshCalls === 0 ? 'outdated' : 'current' }
      case 'explorer.refresh': {
        refreshCalls += 1
        if (screen === 'refreshFailure' && refreshCalls === 1) {
          return { status: 'unavailable', reason: 'offline' }
        }
        const workspaceId =
          'workspaceId' in input && typeof input.workspaceId === 'string'
            ? input.workspaceId
            : primary
        const published = indexFor(
          workspaceId,
          'tree' in input && input.tree === 'head' ? 'head' : 'working',
          3
        )
        indexes = [
          published,
          ...indexes.filter(
            (one) => one.workspaceId !== published.workspaceId || one.tree !== published.tree
          )
        ]
        return { status: 'ready', index: published }
      }
      case 'explorer.capabilities': {
        const filters =
          'query' in input && input.query && typeof input.query === 'object' ? input.query : {}
        const text =
          'text' in filters && typeof filters.text === 'string' ? filters.text.toLowerCase() : ''
        const transport = 'transport' in filters ? filters.transport : null
        const entry = 'entry' in filters ? filters.entry : null
        const affected = 'affected' in filters ? filters.affected : null
        const items =
          environment.data === 'empty' && screen === 'search'
            ? []
            : [capability, second].filter(
                (item) =>
                  item.name.includes(text) &&
                  (!transport || transport === item.transport) &&
                  (!entry || entry === item.entry) &&
                  (!affected || item.usedFrom.some((from) => from === affected))
              )
        return { status: 'ok', items, plugins: [], cursor: null }
      }
      case 'explorer.handlers': {
        const asked = 'start' in input ? input.start : null
        const save =
          asked && typeof asked === 'object' && 'name' in asked && asked.name === second.name
        const next = save ? { ...handler, symbol: 'saveProduct' } : handler
        return {
          status: 'ok',
          handlers: [
            {
              site: { ...site, ...next },
              status: 'resolved',
              next,
              citations: save ? [] : [citation]
            }
          ],
          limits: []
        }
      }
      case 'explorer.steps': {
        const upstream = 'direction' in input && input.direction === 'used_by'
        return {
          status: 'ok',
          cursor: null,
          limits: [],
          dynamicCalls: 0,
          steps: [
            {
              id: upstream ? 'open-catalog' : 'read-products',
              kind: 'call',
              status: 'resolved',
              site: upstream
                ? {
                    path: 'src/catalog/view.ts',
                    symbol: 'openCatalog',
                    surface: 'desktop-renderer'
                  }
                : {
                    path: 'src/catalog/repository.ts',
                    symbol: 'readProducts',
                    surface: 'desktop-main'
                  },
              target: null,
              via: null,
              effects: [],
              candidates: [],
              citations: [citation],
              next: null,
              stop: null
            }
          ]
        }
      }
      case 'explorer.open':
        return { opened: false, state: 'unsupported' }
      case 'explorer.cancel':
        return { status: 'ok' }
      default:
        return invokeRunCommand(id, input)
    }
  }

  return {
    project,
    commands(params: unknown) {
      const { id, args } = commandsInvokeParams.parse(params)
      if (
        id === 'explorer.projects' &&
        (screen === 'offline' || environment.connection === 'offline') &&
        projectCalls++ === 0
      ) {
        return null
      }
      return { result: invoke(id, args) }
    }
  }
}
