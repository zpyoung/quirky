import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import type { Context, ToolSource } from '@quirky/plugin-sdk'
import { usageSessionId } from '@quirky/plugin-sdk/agent-usage'
import type { OwnershipMap } from '@quirky/plugin-sdk/ownership'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { vi } from 'vitest'
import { z } from 'zod'
import ownership from '../../../plugins/ownership/src/worker'
import { OwnerApprovalBrokerFake } from '../../../plugins/workstreams/src/tests/owner-approval-broker-fake'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import workstreams from '../../../plugins/workstreams/src/worker'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { createExecutionSnapshotsHost } from '../../../src/main/plugins/plugin-execution-snapshot-owner'
import { sendPluginRequest, verifyPluginRequest } from '../../../src/main/plugins/plugin-requests'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'
import { fixtureMap, MAP_FILE, mappedFiles, original, sha256 } from './ownership-map-fixture'

export const PROJECT = 'project:quirky'
export const FOLDER = 'folder:notes'
export const REPO = 'quirky-repo'

export type Tree = { id: string; path: string }
type Launch = Parameters<Context['sessions']['launch']>[0]
type Command = (id: string, context: Context, input: unknown) => Promise<unknown>

export function shipped(id: string, projectScopes: string[]): ValidDiscoveredPlugin {
  return {
    manifest: pluginManifestSchema.parse(
      JSON.parse(
        readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8').replaceAll(
          '__FIRST_V2_HOST__',
          '2.0.0'
        )
      )
    ),
    pluginKey: `quirky.${id}`,
    projectScopes,
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'current'
  }
}

const git = async (cwd: string, ...args: string[]) => {
  const result = await runProcess({
    program: 'git',
    args: ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
    cwd,
    env: process.env,
    timeoutMs: 30_000
  })
  if (result.code !== 0) {
    throw new Error(result.stderr)
  }
  return result.stdout.trim()
}

const reviewSchema = z.object({
  changeId: z.string(),
  held: z.boolean(),
  unverified: z.string().nullable(),
  consumes: z.array(z.string()),
  behaviors: z.array(z.object({ id: z.string(), status: z.string() })),
  overlaps: z.array(z.object({ changeId: z.string(), paths: z.array(z.string()) })),
  wouldHold: z.array(z.object({ domain: z.string(), reasons: z.array(z.string()) })),
  domains: z.array(
    z.object({
      domain: z.string(),
      basis: z.string(),
      constraints: z.array(z.string()),
      conflicts: z.array(z.string()),
      items: z.array(
        z.object({
          class: z.string(),
          mechanism: z.string().nullable(),
          paths: z.array(z.string()),
          reasons: z.array(z.string())
        })
      ),
      coverage: z.object({
        covered: z.boolean(),
        by: z.array(z.object({ kind: z.string(), reference: z.string() })),
        reasons: z.array(z.string())
      }),
      consultation: z
        .object({
          id: z.string(),
          state: z.string(),
          answerBy: z.string(),
          outcome: z.string().nullable(),
          overdue: z.boolean(),
          deadlineAt: z.number(),
          blocked: z.string().nullable()
        })
        .nullable()
    })
  )
})
export type Review = z.infer<typeof reviewSchema>
const outcomeSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({
    ok: z.literal(false),
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional()
  })
])

/** The shipped Ownership and Workstreams workers behind the host's own routing, over a real repository. */
export async function ownershipHost(options: { workstreams?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ownership-host-'))
  const plugins = new Map<string, ValidDiscoveredPlugin>([
    ['quirky.ownership', shipped('ownership', [PROJECT, FOLDER])]
  ])
  if (options.workstreams !== false) {
    plugins.set('quirky.workstreams', shipped('workstreams', [PROJECT, FOLDER]))
  }
  const root = join(directory, 'repo')
  mkdirSync(root, { recursive: true })
  const map = fixtureMap()
  const put = (base: string, path: string, content: string) => {
    mkdirSync(dirname(join(base, path)), { recursive: true })
    writeFileSync(join(base, path), content)
  }
  for (const path of [
    ...mappedFiles(map),
    'plugins/issues/src/ui/panel.ts',
    'plugins/notes/src/notes.ts'
  ]) {
    put(root, path, original(path))
  }
  put(root, MAP_FILE, JSON.stringify(map))
  await git(root, 'init', '-q', '-b', 'main')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'Start')
  await git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  const notes = join(directory, 'notes')
  put(notes, 'plugins/issues/src/ui/panel.ts', 'folder copy\n')

  const trees: Tree[] = []
  const paths = new Map([['notes', notes]])
  const folders = new Set(['notes'])
  const remote = new Set<string>()
  const catalog = () => ({
    approved: plugins.get('quirky.ownership')?.projectScopes ?? [],
    projects: [{ id: 'quirky', displayName: 'Quirky', sourceRepoIds: [REPO] }],
    repos: [{ id: REPO, projectGroupId: null }],
    groups: [],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    worktrees: trees.map(({ id }) => ({ id, repoId: REPO, projectId: 'quirky' })),
    detached: []
  })
  const snapshots = createExecutionSnapshotsHost({
    profileDirectory: join(directory, 'profile'),
    resolveWorkspace: async (id) => {
      const bare = id.replace(/^(worktree|folder):/, '')
      const path = paths.get(bare)
      return path
        ? { kind: folders.has(bare) ? 'folder' : 'git', path, remote: remote.has(bare) }
        : null
    },
    countActiveSessions: () => 0
  })
  const launches: Launch[] = []
  const inbox = new OwnerApprovalBrokerFake()
  const usage = new Map<string, string>()
  const unimplemented = () => {
    throw new Error('Not used by these tests')
  }
  const find = (key: string) => plugins.get(key)

  const context = (pluginKey: string, invocation: Context['invocation']): Context => {
    const supplied = {
      invocation,
      contracts: {},
      profile: {
        directory: async () => ({ path: join(directory, pluginKey), generation: 'current' })
      },
      projects: { catalog: async () => catalog() },
      executionSnapshots: {
        readState: (query: Parameters<Context['executionSnapshots']['readState']>[0]) =>
          snapshots.readState(query),
        run: (request: Parameters<Context['executionSnapshots']['run']>[0]) =>
          snapshots.run(
            pluginKey,
            { ...request, timeoutSeconds: request.timeoutSeconds ?? 120 },
            new AbortController().signal
          )
      },
      workspaces: {
        inspect: async () => ({ exists: true, reachable: true, activeSessions: 0 }),
        createFolder: async ({ name }: { name: string }) => ({
          status: 'created',
          workspaceId: `home-${name}`,
          hostId: 'local',
          path: join(directory, 'homes', name),
          createdFiles: []
        }),
        readFile: async (request: { workspaceId: string; relativePath: string }) => {
          const file = join(paths.get(request.workspaceId) ?? '/missing', request.relativePath)
          if (!existsSync(file)) {
            return { found: false }
          }
          const content = readFileSync(file, 'utf8')
          return { found: true, content, sha256: sha256(content) }
        }
      },
      sessions: {
        launch: async (request: Launch) => {
          launches.push(request)
          return {
            status: 'started',
            sessionId: `owner-${launches.length}`,
            surface: 'chat',
            agent: request.agent,
            model: null,
            startedAt: new Date().toISOString()
          }
        },
        agents: async () => ({ agents: [{ id: 'claude', label: 'Claude', isDefault: true }] }),
        list: async () => ({ sessions: [] }),
        send: async () => ({ status: 'sent' }),
        inspect: async () => ({ found: false, state: 'missing' })
      },
      agentUsage: {
        session: async ({ projectKey, sessionId }: { projectKey: string; sessionId: string }) => {
          const micros = [...usage].find(
            ([launched]) => usageSessionId(projectKey, launched) === sessionId
          )?.[1]
          return {
            sessionId,
            coverage: micros ? 'complete' : 'unavailable',
            samples: micros ? [{ sessionId, micros, currency: 'USD', quality: 'reported' }] : []
          }
        }
      },
      ownerApprovals: { submit: inbox.submit, withdraw: inbox.withdraw, changes: inbox.changes },
      jobs: { checkpoint: vi.fn(async () => ({})) },
      requests: {
        verify: async (request: unknown) => {
          const provider = plugins.get(pluginKey)
          return provider ? verifyPluginRequest(provider, request, find, () => true) : false
        },
        send: (request: Parameters<Context['requests']['send']>[0]) => send(pluginKey, request)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands exercised here use only these supplied host capabilities.
    return supplied as unknown as Context
  }

  const workers = new Map<string, Command>()
  const start = async () => {
    for (const [id, plugin] of [
      ['ownership', ownership],
      ['workstreams', workstreams]
    ] as const) {
      const { commands, provides = [] } = shipped(id, []).manifest.contributes
      workers.set(
        `quirky.${id}`,
        await preparePlugin(plugin, [
          ...commands.map((command) => command.id),
          ...provides.map(({ handler }) => handler)
        ])
      )
    }
  }
  await start()
  const run = (
    pluginKey: string,
    id: string,
    invocation: Context['invocation'],
    input: unknown
  ) => {
    const worker = workers.get(pluginKey)
    if (!worker) {
      throw new Error(`Missing worker: ${pluginKey}`)
    }
    return worker(id, context(pluginKey, invocation), input)
  }
  const send = (
    pluginKey: string,
    request: Parameters<Context['requests']['send']>[0],
    caller = plugins.get(pluginKey)
  ) => {
    if (!caller) {
      throw new Error(`${pluginKey} is not enabled`)
    }
    return sendPluginRequest(
      caller,
      request,
      find,
      () => true,
      async (provider) => ({
        commands: [],
        lastActivityAt: () => 0,
        deliverEvent: unimplemented,
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: () => {},
        onExit: () => {},
        invokeCommand: (id, input, invocation) => run(provider.pluginKey, id, invocation, input)
      })
    )
  }

  const scopes = [PROJECT, FOLDER]
  const agent = (session: string, workspace: string): ToolSource => ({
    agent: 'claude',
    session,
    workspace
  })
  const call = async (
    name: string,
    input: Record<string, unknown>,
    source?: ToolSource,
    projectKey = PROJECT
  ) =>
    outcomeSchema.parse(
      await run(
        'quirky.ownership',
        'tools.dispatch',
        {
          kind: 'local-cli',
          subject: 'cli',
          projectKeys: scopes,
          ...(source ? { source } : {})
        },
        { method: 'call', projectKey, name, input }
      )
    )
  const value = async (...request: Parameters<typeof call>) => {
    const outcome = await call(...request)
    if (!outcome.ok) {
      throw new Error(`${outcome.code}: ${outcome.message}`)
    }
    return outcome.value
  }
  const asOwner = { kind: 'desktop' as const, subject: 'owner', projectKeys: scopes }
  const act = async (change: Record<string, unknown>, projectKey = PROJECT) =>
    outcomeSchema.parse(
      await run('quirky.ownership', 'panel.action', asOwner, { projectKey, change })
    )
  const inWorkstreams = (action: string, payload: Record<string, unknown>) =>
    run('quirky.workstreams', 'panel.action', asOwner, { projectKey: PROJECT, action, payload })

  const readWorkstreams = <Value>(read: (db: WorkstreamsDb) => Value) => {
    const db = new WorkstreamsDb(join(directory, 'quirky.workstreams', 'workstreams.db'))
    try {
      return read(db)
    } finally {
      db.close()
    }
  }

  /** A person accepts the map, the way the panel does. */
  const acceptProposal = async (projectKey = PROJECT) => {
    const { maps } = z
      .object({
        maps: z.array(z.object({ state: z.string(), memberKey: z.string(), digest: z.string() }))
      })
      .parse(await run('quirky.ownership', 'panel.read', asOwner, { projectKey }))
    const proposed = maps.find(({ state }) => state === 'proposed')
    return act(
      {
        action: 'map.accept',
        memberKey: proposed?.memberKey ?? '',
        digest: proposed?.digest ?? ''
      },
      projectKey
    )
  }

  return {
    directory,
    plugins,
    map,
    launches,
    inbox,
    usage,
    trees,
    folders,
    remote,
    git,
    put,
    agent,
    call,
    value,
    act,
    inWorkstreams,
    readWorkstreams,
    send,
    review: async (...request: Parameters<typeof call>): Promise<Review> =>
      reviewSchema.parse(await value(...request)),
    gate: async (changeId: string) => {
      const outcome = await call('ownership_gate', { changeId })
      return outcome.ok ? 'passed' : outcome.code
    },
    panel: (projectKey = PROJECT) => run('quirky.ownership', 'panel.read', asOwner, { projectKey }),
    panelCommand: (id: string, input: unknown, kind: 'desktop' | 'paired-device' = 'desktop') =>
      run('quirky.ownership', id, { ...asOwner, kind }, input),
    tick: () =>
      run(
        'quirky.ownership',
        'job.tick',
        { kind: 'job', subject: 'quirky.ownership', projectKeys: scopes },
        { lease: { jobId: 'ownership.follow', token: 'lease' } }
      ),
    /** Workers forget everything in memory, as after a restart or an update. */
    restart: async () => {
      ownership.dispose?.()
      workstreams.dispose?.()
      await start()
    },
    worktree: async (id: string): Promise<Tree> => {
      const tree = { id, path: join(directory, id) }
      await git(root, 'worktree', 'add', '-q', '-b', id, tree.path, 'origin/main')
      trees.push(tree)
      paths.set(id, tree.path)
      return tree
    },
    advanceMain: async (files: Record<string, string | null>) => {
      for (const [path, content] of Object.entries(files)) {
        if (content === null) {
          rmSync(join(root, path))
        } else {
          put(root, path, content)
        }
      }
      await git(root, 'add', '-A')
      await git(root, 'commit', '-qm', 'Advance')
      await git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    },
    acceptProposal,
    adoptMap: async (tree: Tree, input: Record<string, unknown> = {}) => {
      await value('ownership_map_propose', {
        path: MAP_FILE,
        workspaceId: `worktree:${tree.id}`,
        ...input
      })
      return acceptProposal()
    },
    putNote: (path: string, content: string) => put(notes, path, content),
    /** One mapped file that the folder has. */
    folderMap: (): OwnershipMap => ({
      ...map,
      mechanisms: map.mechanisms.slice(0, 1).map((mechanism) => ({
        ...mechanism,
        authority: {
          provider: null,
          modules: [
            {
              path: 'plugins/issues/src/launch.ts',
              declares: ['launch'],
              digest: sha256('launch\n')
            }
          ]
        }
      }))
    }),
    holderOf: (workspaceId: string) =>
      readWorkstreams((db) => db.findActiveWorkspaceHolder(workspaceId)?.id ?? null),
    workstream: async (tree: Tree) => {
      const created = z.object({ ok: z.literal(true), value: z.object({ id: z.string() }) }).parse(
        await run('quirky.workstreams', 'tools.dispatch', asOwner, {
          method: 'call',
          projectKey: PROJECT,
          name: 'workstreams_create',
          input: {
            name: `Work in ${tree.id}`,
            goal: 'Exercise ownership',
            launchOrchestrator: false,
            liaisonEnabled: false,
            attachedWorkspaces: [
              {
                workspaceId: `worktree:${tree.id}`,
                hostId: 'local',
                repoId: REPO,
                label: tree.id,
                isFolder: false
              }
            ]
          }
        })
      )
      return created.value.id
    },
    /** Reviews enough checked changes for a person to turn things on. */
    finishPilot: async (tree: Tree, path = 'plugins/issues/src/ui/panel.ts') => {
      put(tree.path, path, 'pilot\n')
      for (let index = 0; index < 5; index += 1) {
        const { changeId } = reviewSchema.parse(
          await value('ownership_check', { workspaceId: `worktree:${tree.id}` })
        )
        await act({ action: 'change.assess', changeId, verdict: 'clean', minutes: 1, note: '' })
        await act({ action: 'change.close', changeId })
      }
      await git(tree.path, 'checkout', '-q', '--', path)
    },
    /** The person's answer in Workstreams, which is the only place they are asked. */
    answerAsPerson: (
      workstreamId: string,
      decisionId: string,
      answer: { optionId?: string | null; text?: string | null }
    ) => inWorkstreams('decision.answer', { workstreamId, decisionId, ...answer }),
    close: () => {
      ownership.dispose?.()
      workstreams.dispose?.()
      rmSync(directory, { recursive: true, force: true })
    }
  }
}
export type OwnershipHost = Awaited<ReturnType<typeof ownershipHost>>
