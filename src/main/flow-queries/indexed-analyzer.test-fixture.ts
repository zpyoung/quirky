import { readFileSync } from 'node:fs'
import { vi } from 'vitest'
import { provideBehavior } from '../../../plugins/code-intelligence/src/behavior-provider'
import { provideConsumers } from '../../../plugins/code-intelligence/src/consumers-provider'
import { indexedWorkspace } from '../../../plugins/code-intelligence/src/fixtures/indexed-workspace'
import type { SourceHostOptions } from '../../../plugins/code-intelligence/src/fixtures/source-host'
import { provideFlow } from '../../../plugins/code-intelligence/src/flow-provider'
import { provideSavedIndexes } from '../../../plugins/code-intelligence/src/pinned-index-provider'
import { provideSummary } from '../../../plugins/code-intelligence/src/summary-provider'
import { SYSTEM_EXPLORER } from '../../shared/behavior-review/system-explorer'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { AnalyzerPluginHost } from '../behavior-review/analyzed-workspace'
import type { ValidDiscoveredPlugin } from '../plugins/plugin-discovery'
import type { PluginWorkerHandle } from '../plugins/plugin-host-process'
import { createProviderReads } from '../plugins/plugin-provider-read'

/** A bundled plugin as the host found it, with its real manifest. */
export function bundledPlugin(id: string, projectScopes: string[]): ValidDiscoveredPlugin {
  const file = new URL(`../../../plugins/${id}/quirky-plugin.json`, import.meta.url)
  const manifest = pluginManifestSchema.parse(
    JSON.parse(readFileSync(file, 'utf8').replace('__FIRST_V2_HOST__', '2.0.0'))
  )
  return {
    pluginKey: `${manifest.publisher}.${manifest.id}`,
    rootDir: `/${id}`,
    isDev: false,
    contentHash: 'one',
    projectScopes,
    generation: 'one',
    consentFingerprint: id,
    manifest
  }
}

/** The real Code Intelligence over files in memory, behind the routes and grants of the host. */
export function indexedAnalyzer(files: Record<string, string>, options?: SourceHostOptions) {
  const workspace = indexedWorkspace(files, undefined, options)
  const { host, directory, open } = workspace
  const { projectKey, workspaceId } = host
  const kind = options?.kind ?? 'git'
  const state = {
    installed: true,
    remote: false,
    granted: [projectKey],
    /** What the owner's settings say, while the running plugin still holds an older copy. */
    stored: null as string[] | null
  }
  const plugin = () => (state.installed ? bundledPlugin('code-intelligence', state.granted) : null)
  const invokeCommand = vi.fn<PluginWorkerHandle['invokeCommand']>(
    async (handler, input, invocation) => {
      const context = { ...host.context(directory), invocation }
      switch (handler) {
        case 'flow.trace':
          return provideFlow('trace_flow', context, input, open)
        case 'flow.impact':
          return provideFlow('change_impact', context, input, open)
        case 'behavior.compare':
          return provideBehavior(context, input, open)
        case 'summary.read':
          return provideSummary(context, input, open)
        case 'consumers.read':
          return provideConsumers(context, input, open)
        case 'index.saved':
          return provideSavedIndexes(context, input, open)
        default:
          throw new Error(`Nothing should call ${handler}`)
      }
    }
  )
  const ensure = async (): Promise<PluginWorkerHandle> => ({
    commands: [],
    invokeCommand,
    deliverEvent: () => {},
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: () => {},
    onExit: () => {}
  })
  const id = workspaceId.replace(/^(worktree|folder):/, '')
  const projectCatalog = async () => ({
    projects: kind === 'git' ? [{ id: 'p1', displayName: 'App', sourceRepoIds: ['r1'] }] : [],
    folders: kind === 'git' ? [] : [{ id, name: 'Notes', projectGroupId: null }],
    repos: kind === 'git' ? [{ id: 'r1', projectGroupId: null }] : [],
    worktrees: kind === 'git' ? [{ id, repoId: 'r1', projectId: 'p1' }] : [],
    groups: []
  })
  const hostOptions: AnalyzerPluginHost['options'] = {
    projectCatalog,
    projectGrants: () => ({ [SYSTEM_EXPLORER.pluginKey]: state.stored ?? state.granted }),
    sourceSnapshots: {
      resolveWorkspace: async () => ({ kind, path: '/workspace', remote: state.remote }),
      pinnedTrees: undefined
    }
  }
  const plugins: AnalyzerPluginHost = {
    providers: createProviderReads(
      { whenReady: async () => {}, options: hostOptions },
      plugin,
      ensure
    ),
    findValidPlugin: plugin,
    options: hostOptions
  }
  return { ...workspace, plugins, state, invokeCommand, ensure, plugin, projectKey, workspaceId }
}
