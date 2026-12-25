import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  approvedRequirementsListResult,
  approvedRequirementsReadResult
} from '../../shared/plugins/approved-requirements'
import {
  pluginManifestSchema,
  qualifiedPluginKey,
  type PluginManifest
} from '../../shared/plugins/plugin-manifest'
import { requirementVerdictsResult } from '../../shared/plugins/requirement-verdicts'
import type { ApprovedRequirementsPort } from './plugin-approved-requirements'
import { authorizeSource } from './plugin-source-identity'
import { PluginWorkflows } from './plugin-workflows'

export const PLUGIN = 'lab.explorer'
export const PROJECT = 'project:service'
export const FOLDER = 'folder:notes'
export const MAIN_WORKTREE = 'repo::/src/main'
export const REQUIRES = {
  commands: 1,
  projects: 1,
  invocation: 1,
  approvedRequirements: 1,
  'approvedRequirements.verdicts': 1
}

export const explorerManifest = (requires: Record<string, number> = REQUIRES) => ({
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'explorer',
  name: 'Explorer',
  version: '1.0.0',
  main: 'worker.mjs',
  engines: { quirky: '>=1.0.0' },
  requires,
  capabilities: [{ kind: 'projects:read' }, { kind: 'approvedRequirements:read' }],
  contributes: { commands: [{ id: 'show', title: 'Show', internal: true }] }
})

/** The `project:service` project and a folder workspace, as one plugin with both grants sees them. */
export async function approvedRequirementsReader(
  port: ApprovedRequirementsPort | undefined,
  {
    cleanups,
    temporaryDirectories,
    requires,
    manifest = pluginManifestSchema.parse(explorerManifest(requires))
  }: {
    cleanups: (() => unknown)[]
    temporaryDirectories: string[]
    requires?: Record<string, number>
    /** The plugin that asks. */
    manifest?: PluginManifest
  }
) {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-approved-requirements-'))
  temporaryDirectories.push(directory)
  const pluginKey = qualifiedPluginKey(manifest)
  const plugin = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest
    },
    'installed',
    { projectGrants: { [pluginKey]: [PROJECT, FOLDER] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  const catalog = {
    projects: [
      { id: 'service', displayName: 'Service', sourceRepoIds: ['repo'] },
      { id: 'other', displayName: 'Other', sourceRepoIds: ['elsewhere'] }
    ],
    repos: [
      { id: 'repo', projectGroupId: null },
      { id: 'elsewhere', projectGroupId: null }
    ],
    worktrees: [
      { id: MAIN_WORKTREE, repoId: 'repo', projectId: 'service' },
      { id: 'elsewhere::/src/other', repoId: 'elsewhere', projectId: 'other' }
    ],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    groups: []
  }
  const grants: Record<string, string[]> = { [pluginKey]: [PROJECT, FOLDER] }
  const workflows = new PluginWorkflows(
    join(directory, 'profile'),
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    async () => structuredClone(catalog),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { projectGrants: () => grants, approvedRequirements: port }
  )
  cleanups.push(() => workflows.close())
  workflows.reconcile([plugin])
  const call = workflows.bind(plugin)
  const list = async (more: Record<string, unknown> = {}) =>
    approvedRequirementsListResult.parse(
      await call('approvedRequirements.list', { projectKey: PROJECT, ...more })
    )
  const read = async (objectiveId: string, more: Record<string, unknown> = {}) =>
    approvedRequirementsReadResult.parse(
      await call('approvedRequirements.read', { projectKey: PROJECT, objectiveId, ...more })
    )
  const verdicts = async (objectiveId: string, more: Record<string, unknown> = {}) =>
    requirementVerdictsResult.parse(
      await call('approvedRequirements.verdicts', { projectKey: PROJECT, objectiveId, ...more })
    )
  return {
    catalog,
    grants,
    call,
    list,
    read,
    verdicts,
    listed: async (more?: Record<string, unknown>) => {
      const answer = await list(more)
      return answer.state === 'ok'
        ? answer.objectives.map(({ objectiveId, workspaceId }) => [objectiveId, workspaceId])
        : answer.state
    }
  }
}
