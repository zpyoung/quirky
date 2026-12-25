import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { WORKSPACE_IDS } from './harness-bridge-host.mjs'

const MANIFEST = path.resolve(import.meta.dirname, '../../../plugins/issues/quirky-plugin.json')
const PLUGIN_KEY = 'quirky.issues'

export const FOLDER_GRANT = WORKSPACE_IDS.folder
export const PROJECT_GRANT = 'project:project-1'

const id = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
const TOOLS = [
  {
    name: 'list',
    description: 'List the issues of this project',
    inputSchema: { type: 'object', properties: {} }
  },
  { name: 'show', description: 'Show one issue with its comments', inputSchema: id },
  { name: 'comment', description: 'Add a comment to an issue', inputSchema: id }
]

/**
 * The shipped Issues plugin as the host sees it, behind the host's own grant checks. Only its
 * worker is a stand-in. It notes every call that gets past those checks, and an input with `revokes`
 * takes the grants back while the call runs.
 */
export function grantIssuesPlugin(host, projectScopes) {
  const calls = []
  const plugin = {
    pluginKey: PLUGIN_KEY,
    rootDir: '/issues',
    manifest: host.pluginManifestSchema.parse(
      JSON.parse(readFileSync(MANIFEST, 'utf8').replace('__FIRST_V2_HOST__', '0.0.0'))
    ),
    consentFingerprint: 'reviewed',
    contentHash: null,
    isDev: false,
    generation: randomUUID(),
    projectScopes
  }
  let approved = true
  let listing = async () => {}
  const worker = {
    commands: plugin.manifest.contributes.commands.map((command) => command.id),
    invokeCommand: async (_command, request, caller) => {
      if (request.method === 'list') {
        const wait = listing
        listing = async () => {}
        await wait()
        return { skill: { name: 'issues', instructions: 'Read issues.' }, tools: TOOLS }
      }
      calls.push({ name: request.name, input: request.input, projects: caller.projectKeys })
      if (request.input.revokes) {
        plugin.projectScopes = []
      }
      return { ok: true, value: { [request.name]: request.input, secret: 'only for the granted' } }
    }
  }
  const enabled = () => (approved ? plugin : null)
  const service = {
    options: {
      projectCatalog: async () => ({
        projects: [{ id: 'project-1', displayName: 'One', sourceRepoIds: ['repo-1'] }],
        folders: [{ id: 'folder-1', name: 'Folder', projectGroupId: null }],
        repos: [{ id: 'repo-1', projectGroupId: null }],
        groups: [],
        worktrees: [{ id: WORKSPACE_IDS['git-worktree'], repoId: 'repo-1', projectId: 'project-1' }]
      })
    },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: () => plugin,
    activationState: () => (approved ? 'approved' : 'disabled'),
    invokeCommand: (key, command, args, caller) =>
      host.invokePluginCommand({ ensure: async () => worker }, enabled, key, command, args, caller)
  }
  return {
    capabilities: { plugins: host.pluginHarnessCapabilities(service) },
    calls,
    grant: (scopes) => (plugin.projectScopes = scopes),
    update: () => (plugin.generation = randomUUID()),
    failNextListing: () => {
      listing = async () => {
        throw new Error('the worker did not answer')
      }
    },
    /** The next listing takes until `release`, and resolves `asked` when it is asked for. */
    holdNextListing: () => {
      const asked = Promise.withResolvers()
      const released = Promise.withResolvers()
      listing = () => {
        asked.resolve()
        return released.promise
      }
      return { asked: asked.promise, release: released.resolve }
    },
    turnOff: () => (approved = false)
  }
}
