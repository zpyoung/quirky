import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { WORKSPACE_IDS } from './harness-bridge-host.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const READER = 'lab.reader'
const READER_PROJECT = 'project:project-1'

/** The app's own language servers, laid out on disk as an installed Quirky has them. */
async function installServers() {
  const resources = mkdtempSync(path.join(tmpdir(), 'quirky-language-install-'))
  const entryFolder = path.join(resources, 'app.asar.unpacked/out/main')
  mkdirSync(entryFolder, { recursive: true })
  await build({
    entryPoints: [path.join(ROOT, 'src/main/language-navigation/language-server-entry.ts')],
    outfile: path.join(entryFolder, 'language-server-entry.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'error'
  })
  symlinkSync(
    path.join(ROOT, 'node_modules/typescript-api/lib'),
    path.join(resources, 'typescript-language')
  )
  return resources
}

/**
 * One pool of real language servers for everything a case opens, with every process it starts
 * counted. Each workspace says for itself where it is, so two of them can have the same id.
 */
export async function withLanguageServers(host, run) {
  const resources = await installServers()
  const before = process.resourcesPath
  process.resourcesPath = resources
  const started = []
  const asked = []
  let gate = null
  const pass = (at) => {
    if (gate?.at !== at) {
      return Promise.resolve()
    }
    gate.reached.resolve()
    return gate.released.promise
  }
  const servers = new host.WorkspaceLanguageServers((start) => {
    const channel = host.forkLanguageServer(start)
    started.push({ ...start, kill: channel.kill })
    return {
      ...channel,
      send: (question) => {
        asked.push(question)
        void pass('questions').then(() => channel.send(question))
      },
      onReply: (listener) =>
        channel.onReply((reply) => void pass('answers').then(() => listener(reply)))
    }
  }, host.languageServerInstalled)

  /** What a chat host needs to use these servers for the workspace `at` names once it is open. */
  const workspaceAt = (at) => ({
    resolveWorkspace: async (id) =>
      id === at.id ? { kind: at.kind, path: at.path, remote: at.remote ?? false } : null
  })
  try {
    await run({
      /** The pool itself, for a plugin service that reads through it too. */
      servers,
      started,
      asked,
      /** Keeps questions from the server, or its finished answers from the host, until `release`;
       *  `reached` resolves with the first. */
      hold(at = 'questions') {
        const [reached, released] = [Promise.withResolvers(), Promise.withResolvers()]
        gate = { at, reached, released }
        return {
          reached: reached.promise,
          release: () => {
            gate = null
            released.resolve()
          }
        }
      },
      /** A chat whose host has these servers. */
      async open(openAnother, options = {}, at = {}) {
        // No plugin is there at all, so nothing here comes from one.
        const plugins = {
          options: { languageServers: servers, sourceSnapshots: workspaceAt(at) },
          whenReady: async () => {},
          getDiscovered: () => []
        }
        const capabilities = host.pluginHarnessSources(plugins)
        const chat = await openAnother({ capabilities, ...options })
        Object.assign(at, {
          id: options.worktree ? `worktree:${WORKSPACE_IDS['git-worktree']}` : WORKSPACE_IDS.folder,
          kind: options.worktree ? 'git' : 'folder',
          path: chat.project
        })
        return chat
      },
      /** A plugin that reads the same worktree through its own leases, as any plugin does. */
      reader(at) {
        const grants = { [READER]: [READER_PROJECT] }
        const id = at.id.slice('worktree:'.length)
        const navigation = new host.PluginLanguageNavigation(
          async () => ({
            projects: [{ id: 'project-1', displayName: 'One', sourceRepoIds: ['repo-1'] }],
            folders: [],
            repos: [{ id: 'repo-1', projectGroupId: null }],
            groups: [],
            worktrees: [{ id, repoId: 'repo-1', projectId: 'project-1' }]
          }),
          {
            projectGrants: () => grants,
            sourceSnapshots: workspaceAt(at),
            languageServers: servers
          }
        )
        const plugin = {
          pluginKey: READER,
          generation: 'one',
          projectScopes: grants[READER],
          manifest: {
            requires: { projects: 1, invocation: 1, languageNavigation: 1 },
            capabilities: [{ kind: 'projects:read' }, { kind: 'languageNavigation:read' }]
          }
        }
        let operations = 0
        return {
          call: (method, input) =>
            navigation.dispatch(
              plugin,
              `languageNavigation.${method}`,
              {
                projectKey: READER_PROJECT,
                ...(method === 'open' || method === 'query'
                  ? { operationId: `reader-${++operations}` }
                  : {}),
                ...(method === 'open' ? { workspaceId: at.id, language: 'typescript' } : {}),
                ...input
              },
              () => {}
            ),
          revoke: () => {
            grants[READER] = []
            plugin.projectScopes = []
          }
        }
      }
    })
  } finally {
    for (const { kill } of started) {
      kill()
    }
    if (before === undefined) {
      delete process.resourcesPath
    } else {
      process.resourcesPath = before
    }
    rmSync(resources, { recursive: true, force: true })
  }
}
