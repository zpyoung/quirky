import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import ts from 'typescript-api'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  languageNavigationCancelResult,
  languageNavigationCloseResult,
  languageNavigationOpenResult,
  languageNavigationQueryResult,
  languageNavigationUpdateResult,
  type LanguageNavigationQueryResult
} from '../../shared/plugins/language-navigation'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { CompilerLibraries } from '../language-navigation/compiler-libraries'
import type { LanguageServerReply } from '../language-navigation/language-question'
import type { LanguageServerChannel } from '../language-navigation/language-server-process'
import { TypescriptNavigation } from '../language-navigation/typescript-navigation'
import { WorkspaceLanguageServers } from '../language-navigation/workspace-language-servers'
import { authorizeSource } from './plugin-source-identity'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { PluginWorkflows } from './plugin-workflows'

const execFileAsync = promisify(execFile)
const PROJECT = 'project:service'
const MAIN = 'worktree:main'
const SIBLING = 'worktree:sibling'
const FOLDER = 'folder:notes'
const REMOTE_FOLDER = 'folder:remote'
const LIB = 'export function build(): number { return 1 }\n'
const APP = "import { build } from './lib'\nconst size: string = build()\n"
const libraries = new CompilerLibraries(
  dirname(createRequire(__filename).resolve('typescript-api'))
)
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd }
  )
}

const manifestInput = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'reader',
  name: 'Language reader',
  version: '1.0.0',
  main: 'worker.mjs',
  engines: { quirky: '>=1.0.0' },
  requires: { commands: 1, projects: 1, invocation: 1, languageNavigation: 1 },
  capabilities: [{ kind: 'projects:read' }, { kind: 'languageNavigation:read' }],
  contributes: { commands: [{ id: 'read', title: 'Read', internal: true }] }
}

function navigationPlugin(id: string, projectScopes: string[]) {
  const pluginKey = `lab.${id}`
  const plugin = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({ ...manifestInput, id })
    },
    'installed',
    { projectGrants: { [pluginKey]: projectScopes } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

type Plugin = ReturnType<typeof navigationPlugin>

/** One consumer's calls. A question names the text it read, as a real caller would. */
function navigatesAs(plugin: Plugin, workflows: PluginWorkflows) {
  const call = workflows.bind(plugin)
  let operations = 0
  const open = async (input: Record<string, unknown> = {}) =>
    languageNavigationOpenResult.parse(
      await call('languageNavigation.open', {
        operationId: `open-${++operations}`,
        projectKey: PROJECT,
        workspaceId: MAIN,
        language: 'typescript',
        ...input
      })
    )
  return {
    open,
    lease: async (input: Record<string, unknown> = {}) => {
      const opened = await open(input)
      if (opened.status !== 'open') {
        throw new Error(JSON.stringify(opened))
      }
      return opened.lease
    },
    ask: async (
      lease: string,
      {
        kind = 'definition',
        relativePath = 'src/app.ts',
        text = APP,
        version,
        at = 'build()',
        ...input
      }: {
        kind?: string
        relativePath?: string
        text?: string
        version?: string
        at?: string
        operationId?: string
        projectKey?: string
      } = {}
    ) => {
      const before = text.slice(0, text.indexOf(at)).split('\n')
      return languageNavigationQueryResult.parse(
        await call('languageNavigation.query', {
          operationId: `ask-${++operations}`,
          projectKey: PROJECT,
          lease,
          kind,
          document: {
            relativePath,
            contentDigest: sha256(text),
            ...(version ? { overlayVersion: version } : {})
          },
          ...(kind === 'diagnostics'
            ? {}
            : { position: { line: before.length, column: before.at(-1)!.length + 1 } }),
          ...input
        })
      )
    },
    update: async (lease: string, overlays: unknown[]) =>
      languageNavigationUpdateResult.parse(
        await call('languageNavigation.update', { projectKey: PROJECT, lease, overlays })
      ),
    cancel: async (lease: string, operationId: string) =>
      languageNavigationCancelResult.parse(
        await call('languageNavigation.cancel', { projectKey: PROJECT, lease, operationId })
      ),
    close: async (target: Record<string, unknown>) =>
      languageNavigationCloseResult.parse(
        await call('languageNavigation.close', { projectKey: PROJECT, ...target })
      )
  }
}

function generationOf(answer: LanguageNavigationQueryResult): string {
  if (answer.status !== 'ok') {
    throw new Error(JSON.stringify(answer))
  }
  return answer.generation
}

type RunningServer = { root: string; crash: () => void; killed: boolean }

/** The real compiler over real files, in this process and held back while `gate` is set. */
function languageHost() {
  const running: RunningServer[] = []
  const hold: { gate: Promise<void> | null; reached: () => void } = {
    gate: null,
    reached: () => {}
  }
  const start = ({
    root,
    configuration
  }: {
    root: string
    configuration: string | null
  }): LanguageServerChannel => {
    const navigation = new TypescriptNavigation(ts, libraries, root, configuration)
    const exit = Promise.withResolvers<void>()
    const server: RunningServer = { root, crash: exit.resolve, killed: false }
    running.push(server)
    let reply: (message: LanguageServerReply) => void = () => {}
    return {
      send: (question) => {
        const { gate } = hold
        void (async () => {
          const answer = navigation.answer(question)
          hold.reached()
          await gate
          reply({ type: 'answer', id: question.id, answer })
        })()
      },
      onReply: (listener) => {
        reply = listener
      },
      exited: exit.promise,
      kill: () => {
        server.killed = true
      }
    }
  }
  /** Keeps the next answer in the server until released, and says when it was computed. */
  const holdAnswers = () => {
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    hold.gate = gate.promise
    hold.reached = reached.resolve
    return {
      reached: reached.promise,
      release: () => {
        hold.gate = null
        gate.resolve()
      }
    }
  }
  return { running, holdAnswers, servers: new WorkspaceLanguageServers(start, () => true) }
}

/** A host with a repository, its sibling worktree, a plain folder and another project's checkout. */
async function navigationHost() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-language-host-')))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const main = join(directory, 'main')
  const sibling = join(directory, 'sibling')
  const folder = join(directory, 'notes')
  const other = join(directory, 'other')
  const source = { 'src/app.ts': APP, 'src/lib.ts': LIB }
  await writeTree(main, {
    ...source,
    'tsconfig.json': '{"compilerOptions":{"strict":true,"types":[]},"include":["src"]}'
  })
  await git(main, 'init', '--initial-branch=main')
  await git(main, 'add', '.')
  await git(main, 'commit', '-m', 'init')
  await git(main, 'worktree', 'add', '-b', 'feature', sibling)
  await writeTree(folder, source)
  await writeTree(other, source)

  const workspaces = new Map<string, ResolvedSnapshotWorkspace>([
    [MAIN, { kind: 'git', path: main, remote: false }],
    [SIBLING, { kind: 'git', path: sibling, remote: false }],
    [FOLDER, { kind: 'folder', path: folder, remote: false }],
    [REMOTE_FOLDER, { kind: 'folder', path: folder, remote: true }],
    ['worktree:other', { kind: 'git', path: other, remote: false }]
  ])
  const catalog = {
    projects: [
      { id: 'service', displayName: 'Service', sourceRepoIds: ['service'] },
      { id: 'other', displayName: 'Other', sourceRepoIds: ['other'] }
    ],
    repos: [
      { id: 'service', projectGroupId: null },
      { id: 'other', projectGroupId: null }
    ],
    worktrees: [
      { id: 'main', repoId: 'service', projectId: 'service' },
      { id: 'sibling', repoId: 'service', projectId: 'service' },
      { id: 'other', repoId: 'other', projectId: 'other' }
    ],
    folders: [
      { id: 'notes', name: 'Notes', projectGroupId: null },
      { id: 'remote', name: 'Remote', projectGroupId: null }
    ],
    groups: []
  }
  const scopes = [PROJECT, FOLDER, REMOTE_FOLDER]
  const grants: Record<string, string[]> = { 'lab.reader': scopes, 'lab.rival': scopes }
  const language = languageHost()
  const workflows = new PluginWorkflows(
    join(directory, 'profile'),
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    async () => catalog,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      projectGrants: () => grants,
      sourceSnapshots: {
        resolveWorkspace: async (workspaceId) => workspaces.get(workspaceId) ?? null
      },
      languageServers: language.servers
    }
  )
  // Closing withdraws every lease, which stops the servers.
  cleanups.push(() => workflows.close())
  const plugin = navigationPlugin('reader', scopes)
  const rival = navigationPlugin('rival', scopes)
  workflows.reconcile([plugin, rival])
  return {
    main,
    sibling,
    folder,
    workspaces,
    catalog,
    grants,
    workflows,
    plugin,
    rivalPlugin: rival,
    ...language,
    reader: navigatesAs(plugin, workflows),
    rival: navigatesAs(rival, workflows)
  }
}

let host: Awaited<ReturnType<typeof navigationHost>>
beforeEach(async () => {
  host = await navigationHost()
})

it.each([
  [
    'a contract version this host lacks',
    { requires: { ...manifestInput.requires, languageNavigation: 2 } },
    'unsupported_contract: languageNavigation@2'
  ],
  [
    'the contract without its permission',
    { capabilities: [{ kind: 'projects:read' }] },
    'languageNavigation requires'
  ]
])('refuses a manifest with %s', (_name, change, message) => {
  const parsed = pluginManifestSchema.safeParse({ ...manifestInput, ...change })
  expect(parsed.error?.issues.map((issue) => issue.message).join('\n')).toContain(message)
})

describe('one server for every consumer', () => {
  it('answers two plugins from one server and keeps the second going after the first closes', async () => {
    const ours = await host.reader.lease()
    const theirs = await host.rival.lease({ language: 'javascript' })
    const definition = {
      status: 'ok',
      revision: 1,
      configuration: 'tsconfig.json',
      document: { relativePath: 'src/app.ts', contentDigest: sha256(APP) },
      locations: [{ origin: 'source', relativePath: 'src/lib.ts', contentDigest: sha256(LIB) }],
      partial: []
    }
    const first = await host.reader.ask(ours)
    expect(first).toMatchObject(definition)
    expect(await host.rival.ask(theirs)).toEqual(first)
    expect(await host.reader.close({ lease: ours })).toEqual({
      closed: true,
      usage: { answers: 1, staleAnswers: 0, cancelledQueries: 0 }
    })
    expect(await host.reader.ask(ours)).toEqual({
      status: 'unavailable',
      reason: 'lease_unavailable'
    })
    expect(await host.rival.ask(theirs)).toMatchObject(definition)
    expect(host.running).toHaveLength(1)
    expect(host.running[0]!.killed).toBe(false)
  })

  it('gives sibling worktrees and a plain folder servers of their own', async () => {
    const edited = LIB.replace('number', 'boolean').replace('1', 'true')
    await writeTree(host.sibling, { 'src/lib.ts': edited })
    const messages: unknown[] = []
    for (const target of [
      { workspaceId: MAIN },
      { workspaceId: SIBLING },
      { projectKey: FOLDER, workspaceId: FOLDER }
    ]) {
      const lease = await host.reader.lease(target)
      const { projectKey = PROJECT } = target
      const answer = await host.reader.ask(lease, { kind: 'diagnostics', projectKey })
      messages.push(answer.status === 'ok' ? answer.diagnostics.map((row) => row.message) : answer)
    }
    const mismatch = (type: string) => [`Type '${type}' is not assignable to type 'string'.`]
    expect(messages).toEqual([mismatch('number'), mismatch('boolean'), mismatch('number')])
    expect(host.running.map((server) => server.root)).toEqual([
      host.main,
      host.sibling,
      host.folder
    ])
  })

  it('keeps two consumers’ conflicting buffers apart on one server', async () => {
    const buffer = (type: string) => ({
      relativePath: 'src/lib.ts',
      version: 'v1',
      content: `export declare function build(): ${type}\n`
    })
    const ours = await host.reader.lease({ overlays: [buffer('string')] })
    const theirs = await host.rival.lease({ overlays: [buffer('boolean')] })
    const [clean, conflicting] = await Promise.all([
      host.reader.ask(ours, { kind: 'diagnostics' }),
      host.rival.ask(theirs, { kind: 'diagnostics' })
    ])
    expect(clean).toMatchObject({ status: 'ok', diagnostics: [] })
    expect(conflicting).toMatchObject({
      diagnostics: [{ message: "Type 'boolean' is not assignable to type 'string'." }]
    })
    expect(host.running).toHaveLength(1)
  })

  it('keeps its leases when the server dies and starts another for the next question', async () => {
    const ours = await host.reader.lease()
    const theirs = await host.rival.lease()
    const before = await host.reader.ask(ours)
    const held = host.holdAnswers()
    const lost = host.reader.ask(ours)
    await held.reached
    host.running[0]!.crash()
    expect(await lost).toEqual({ status: 'unavailable', reason: 'server_failed' })
    held.release()
    expect(await host.rival.ask(theirs)).toEqual(before)
    expect(host.running).toHaveLength(2)
  })
})

describe('what it refuses', () => {
  it.each([
    ['a language without a server', { language: 'rust' }, 'unsupported_language'],
    ['a committed tree', { tree: 'head' }, 'historical_unsupported'],
    ['a base tree', { tree: 'base' }, 'historical_unsupported'],
    ['another host', { hostId: 'ssh:other' }, 'wrong_host'],
    [
      'a folder on another machine',
      { projectKey: REMOTE_FOLDER, workspaceId: REMOTE_FOLDER },
      'peer_unsupported'
    ]
  ])('refuses %s with a reason and starts nothing', async (_name, input, reason) => {
    expect(await host.reader.open(input)).toEqual({ status: 'unavailable', reason })
    expect(host.running).toHaveLength(0)
  })

  it('never answers a version the caller did not read', async () => {
    const lease = await host.reader.lease({
      overlays: [{ relativePath: 'src/app.ts', version: 'v2', content: `// draft\n${APP}` }]
    })
    const stale = { status: 'stale' }
    // The saved file, an older buffer and the right version of the wrong text.
    expect(await host.reader.ask(lease)).toEqual(stale)
    expect(await host.reader.ask(lease, { version: 'v1' })).toEqual(stale)
    expect(await host.reader.ask(lease, { version: 'v2' })).toEqual(stale)
    expect(await host.reader.ask(lease, { version: 'v2', text: `// draft\n${APP}` })).toMatchObject(
      { status: 'ok', document: { overlayVersion: 'v2' } }
    )
  })

  it('answers alike for a lease that is foreign, closed or made up', async () => {
    const ours = await host.reader.lease()
    const unavailable = { status: 'unavailable', reason: 'lease_unavailable' }
    expect(await host.rival.ask(ours)).toEqual(unavailable)
    expect(await host.reader.ask(ours, { projectKey: FOLDER })).toEqual(unavailable)
    expect(await host.reader.ask('8af5c05e-8750-4314-bfc0-9269cd1e4542')).toEqual(unavailable)
    expect(await host.rival.close({ lease: ours })).toEqual({ closed: false, usage: null })
  })

  it('keeps a workspace out of reach of a project it does not belong to', async () => {
    await expect(host.reader.open({ workspaceId: 'worktree:other' })).rejects.toThrow(
      'scope_denied'
    )
    await expect(
      host.reader.open({ projectKey: 'project:other', workspaceId: 'worktree:other' })
    ).rejects.toThrow('scope_denied')
  })
})

describe('late answers', () => {
  async function askedWhileHeld() {
    const lease = await host.reader.lease()
    const held = host.holdAnswers()
    const pending = host.reader.ask(lease, { operationId: 'slow' })
    // Observed at once, since some of these reject before the test awaits them.
    const outcome = pending.then(
      (answer) => answer,
      (error: unknown) => (error instanceof Error ? error.message : error)
    )
    await held.reached
    return { lease, held, outcome }
  }

  it('discards one from before the caller’s buffers changed', async () => {
    const { lease, held, outcome } = await askedWhileHeld()
    const content = `\n${LIB}`
    expect(
      await host.reader.update(lease, [{ relativePath: 'src/lib.ts', version: 'v1', content }])
    ).toMatchObject({ status: 'updated', revision: 2 })
    expect(await outcome).toEqual({ status: 'stale' })
    held.release()
    expect(await host.reader.ask(lease)).toMatchObject({
      revision: 2,
      locations: [{ overlayVersion: 'v1', range: { startLine: 2 } }]
    })
  })

  it('answers a changed file only under its new digest', async () => {
    const lease = await host.reader.lease()
    const before = await host.reader.ask(lease)
    await writeTree(host.main, { 'src/lib.ts': `\n${LIB}`, 'src/app.ts': `\n${APP}` })
    expect(await host.reader.ask(lease)).toEqual({ status: 'stale' })
    const after = await host.reader.ask(lease, { text: `\n${APP}` })
    expect(after).toMatchObject({
      locations: [{ contentDigest: sha256(`\n${LIB}`), range: { startLine: 2 } }]
    })
    expect(generationOf(after)).not.toBe(generationOf(before))
  })

  it('discards one once the owner withdraws the project, and stops the unused server', async () => {
    const { held, outcome } = await askedWhileHeld()
    host.grants['lab.reader'] = [FOLDER]
    held.release()
    expect(await outcome).toBe('scope_denied')
    expect(host.running[0]!.killed).toBe(true)
  })

  it('discards one from a plugin version that was replaced', async () => {
    const { held, outcome } = await askedWhileHeld()
    host.workflows.reconcile([{ ...host.plugin, generation: 'gen-2' }, host.rivalPlugin])
    held.release()
    expect(await outcome).toBe('stale_generation')
    expect(host.running[0]!.killed).toBe(true)
  })

  it('discards one once another folder stands where the workspace was', async () => {
    const { lease, held, outcome } = await askedWhileHeld()
    await rename(host.main, `${host.main}-moved`)
    await writeTree(host.main, { 'src/app.ts': APP, 'src/lib.ts': LIB })
    held.release()
    expect(await outcome).toEqual({ status: 'stale' })
    expect(await host.reader.ask(lease)).toEqual({ status: 'stale' })
  })

  it('gives up a cancelled question at once and leaves the lease working', async () => {
    const { lease, held, outcome } = await askedWhileHeld()
    expect(await host.rival.cancel(lease, 'slow')).toEqual({ cancelled: false })
    expect(await host.reader.cancel(lease, 'slow')).toEqual({ cancelled: true })
    expect(await outcome).toEqual({ status: 'cancelled' })
    held.release()
    expect(await host.reader.ask(lease)).toMatchObject({ status: 'ok' })
    expect(await host.reader.close({ lease })).toMatchObject({
      usage: { answers: 1, cancelledQueries: 1 }
    })
  })

  it('discards one whose lease was closed', async () => {
    const { lease, held, outcome } = await askedWhileHeld()
    await host.reader.close({ lease })
    expect(await outcome).toEqual({ status: 'unavailable', reason: 'lease_unavailable' })
    held.release()
  })
})
