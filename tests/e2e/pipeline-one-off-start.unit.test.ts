import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { pluginManifestSchema, type PluginManifest } from '../../src/shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { PluginExecutionLeaseRegistry } from '../../src/main/plugins/plugin-execution-leases'
import {
  startPluginWorker,
  type PluginWorkerHandle
} from '../../src/main/plugins/plugin-host-process'
import {
  profileDataDirectory,
  type ProjectIdentities
} from '../../src/main/plugins/plugin-project-scopes'
import { PluginWorkflows } from '../../src/main/plugins/plugin-workflows'

const projectKey = 'project:roundtable'
const workspace = 'worktree:wrk5-7'
// the issue the owner started the Feature pipeline on in round 18 (WRK5-7 in Roundtable).
const issueTitle = 'Save a whole chat as a Markdown file'

const directories: string[] = []
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  for (const dir of directories.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function shippedManifest(id: string): Promise<PluginManifest> {
  return pluginManifestSchema.parse(
    JSON.parse(
      (await readFile(resolve(`plugins/${id}/quirky-plugin.json`), 'utf8')).replaceAll(
        '__FIRST_V2_HOST__',
        '2.0.0'
      )
    )
  )
}

function discovered(id: string, manifest: PluginManifest, rootDir: string): ValidDiscoveredPlugin {
  return {
    manifest,
    pluginKey: `quirky.${id}`,
    projectId: projectKey,
    projectScopes: [projectKey],
    rootDir,
    isDev: false,
    contentHash: null,
    consentFingerprint: `${id}-consent`,
    generation: 'generation-1'
  }
}

/** Starts Pipelines and Workstreams as real worker processes behind the host's request route. */
async function startHost(issuesManifest: PluginManifest) {
  const root = await mkdtemp(join(tmpdir(), 'pipeline-one-off-host-'))
  directories.push(root)
  await Promise.all([
    build({
      entryPoints: [resolve('src/main/plugins/plugin-host-entry.ts')],
      outfile: join(root, 'host.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    }),
    ...['pipelines', 'workstreams'].map((id) =>
      build({
        entryPoints: [resolve(`plugins/${id}/src/worker.ts`)],
        outfile: join(root, id, 'worker.mjs'),
        bundle: true,
        platform: 'node',
        format: 'esm',
        alias: {
          '@quirky/plugin-sdk/live-resources': resolve('src/packages/plugin-sdk/live-resources.js'),
          '@quirky/plugin-sdk/budget-reservations': resolve(
            'src/packages/plugin-sdk/budget-reservations.js'
          ),
          '@quirky/plugin-sdk/check-results': resolve('src/packages/plugin-sdk/check-results.js'),
          '@quirky/plugin-sdk/paired-text': resolve('src/packages/plugin-sdk/paired-text.js'),
          '@quirky/plugin-sdk/trajectory': resolve('src/packages/plugin-sdk/trajectory.js'),
          '@quirky/plugin-sdk/effect-receipts': resolve(
            'src/packages/plugin-sdk/effect-receipts.js'
          ),
          '@quirky/plugin-sdk/handoff': resolve('src/packages/plugin-sdk/handoff.js'),
          '@quirky/plugin-sdk/recovery-state': resolve('src/packages/plugin-sdk/recovery-state.js'),
          '@quirky/plugin-sdk/referee': resolve('src/packages/plugin-sdk/referee.js'),
          '@quirky/plugin-sdk': resolve('src/packages/plugin-sdk/worker.js')
        },
        // yaml's CommonJS build requires node builtins, which an ESM bundle cannot do on its own.
        banner: {
          js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
        },
        logLevel: 'silent'
      })
    )
  ])
  const issues = discovered('issues', issuesManifest, join(root, 'issues'))
  const pipelines = discovered(
    'pipelines',
    await shippedManifest('pipelines'),
    join(root, 'pipelines')
  )
  const workstreams = discovered(
    'workstreams',
    await shippedManifest('workstreams'),
    join(root, 'workstreams')
  )
  const catalog: ProjectIdentities = {
    projects: [{ id: 'roundtable', displayName: 'Roundtable', sourceRepoIds: ['roundtable-repo'] }],
    repos: [{ id: 'roundtable-repo', projectGroupId: null }],
    groups: [],
    folders: [],
    worktrees: [{ id: 'wrk5-7', repoId: 'roundtable-repo', projectId: 'roundtable' }]
  }
  const launch = vi.fn(async () => ({
    status: 'started' as const,
    sessionId: 'discovery-claude',
    surface: 'terminal' as const,
    agent: 'claude',
    model: null,
    startedAt: new Date().toISOString()
  }))
  const logs: string[] = []
  const workers = new Map<string, Promise<PluginWorkerHandle>>()
  const ensure = (plugin: ValidDiscoveredPlugin): Promise<PluginWorkerHandle> => {
    const running = workers.get(plugin.pluginKey)
    if (running) {
      return running
    }
    const { manifest } = plugin
    const started = startPluginWorker({
      pluginId: plugin.pluginKey,
      rootDir: plugin.rootDir,
      mainEntry: 'worker.mjs',
      entryPath: join(root, 'host.cjs'),
      grantedCapabilities: manifest.capabilities.map((capability) => capability.kind),
      prepare: {
        activationId: randomUUID(),
        commands: [
          ...manifest.contributes.commands.map((command) => command.id),
          ...(manifest.contributes.provides ?? []).map((provider) => provider.handler),
          ...(manifest.contributes.liveResources ?? []).map((resource) => resource.handler)
        ],
        events: [],
        contracts: manifest.requires ?? {}
      },
      log: (_level, line) => logs.push(`${plugin.pluginKey}: ${line}`),
      executeHostCall: async (method, raw, scope) => {
        try {
          return { ok: true, value: await workflows.bind(plugin, scope)(method, raw) }
        } catch (error) {
          return {
            ok: false,
            code: 'action_failed',
            error: error instanceof Error ? error.message : String(error)
          }
        }
      }
    })
    workers.set(plugin.pluginKey, started)
    return started
  }
  const workflows = new PluginWorkflows(
    root,
    undefined,
    async () => null,
    () => true,
    async () => {},
    async () => catalog,
    ensure,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      readState: async () => ({
        state: 'git' as const,
        headOid: 'a'.repeat(40),
        dirty: false,
        dirtyPaths: [],
        branch: 'wrk5-7',
        activeSessions: 0
      }),
      run: vi.fn()
    },
    undefined,
    {
      executionLeases: new PluginExecutionLeaseRegistry(),
      sessions: {
        launch,
        stop: vi.fn(async () => ({ status: 'stopped' as const })),
        inspect: vi.fn(),
        setTitle: vi.fn(),
        startChat: vi.fn(),
        readChat: vi.fn(),
        readReply: vi.fn(),
        continueChat: vi.fn(),
        accessSupport: vi.fn(),
        agents: vi.fn(),
        list: vi.fn(),
        send: vi.fn()
      }
    }
  )
  workflows.reconcile([issues, pipelines, workstreams])
  cleanups.push(async () => {
    for (const worker of workers.values()) {
      await (await worker).dispose()
    }
    workflows.close()
  })
  const operationId = 'issue-start-wrk5-7'
  // exactly what plugins/issues/src/work-intents.ts sends for a pipeline start.
  const startFromIssue = (reviewed?: string) =>
    workflows.bind(issues, { check: () => {} })('requests.send', {
      pluginKey: pipelines.pluginKey,
      projectKey,
      name: 'runs.start',
      version: reviewed ? 2 : 1,
      input: {
        ...(reviewed ? { prompt: reviewed } : {}),
        operationId,
        workspace,
        brief: issueTitle,
        tracker: {
          namespace: 'quirky.issues',
          uid: 'issue-uid-wrk5-7',
          id: 'WRK5-7',
          revision: 1,
          projectKey
        },
        approval: { subject: 'owner', digest: 'b'.repeat(64), expiresAt: Date.now() + 600_000 }
      }
    })
  const savedRun = () => {
    const db = new PipelinesDb(profileDataDirectory(root, pipelines.pluginKey))
    try {
      return new PipelineRunStore(db).getActiveOneOffByWorkspace(projectKey, workspace)
    } finally {
      db.close()
    }
  }
  return { startFromIssue, launch, logs, savedRun, operationId }
}

it('starts Claude on Discovery when Issues starts the Feature pipeline through the real host', async () => {
  const host = await startHost(await shippedManifest('issues'))
  const response = await host.startFromIssue()
  expect(response, host.logs.join('\n')).toMatchObject({
    available: true,
    result: { status: 'committed', operationId: host.operationId }
  })
  expect(host.launch).toHaveBeenCalledTimes(1)
  expect(host.launch).toHaveBeenCalledWith(
    'quirky.workstreams',
    expect.objectContaining({
      projectKey,
      workspaceId: workspace,
      agent: 'claude',
      prompt: expect.stringContaining(issueTitle)
    }),
    projectKey
  )
  const run = host.savedRun()
  expect(run?.currentStageId).toBe('discovery')
  expect(run?.stages.discovery?.sessions).toMatchObject([
    { sessionId: 'discovery-claude', agent: 'claude', outcome: 'running' }
  ])
}, 60_000)

it('starts the first stage with the whole reviewed brief through runs.start version 2', async () => {
  const manifest = await shippedManifest('issues')
  const requests = manifest.contributes.requests!
  const first = requests.find((r) => r.pluginKey === 'quirky.pipelines' && r.name === 'runs.start')!
  requests.push({ ...first, version: 2 })
  const host = await startHost(manifest)
  const reviewed = `${issueTitle}\n\nKeep attachments as links.`
  const response = await host.startFromIssue(reviewed)

  expect(response, host.logs.join('\n')).toMatchObject({
    available: true,
    result: { status: 'committed', launch: { state: 'confirmed', sessionId: 'discovery-claude' } }
  })
  expect(host.launch).toHaveBeenCalledWith(
    'quirky.workstreams',
    expect.objectContaining({ prompt: expect.stringContaining(reviewed) }),
    projectKey
  )
}, 60_000)

it('stops the run and says why when an older Issues cannot let Pipelines start the stage', async () => {
  const manifest = await shippedManifest('issues')
  const older = structuredClone(manifest)
  for (const request of older.contributes.requests ?? []) {
    request.dependencies = request.dependencies?.filter(
      (dependency) => !['scope.get', 'scope.startWorker'].includes(dependency.name)
    )
  }
  const host = await startHost(older)
  const response = await host.startFromIssue()
  expect(response, host.logs.join('\n')).toMatchObject({
    available: true,
    result: {
      status: 'refused',
      operationId: host.operationId,
      reason: expect.stringContaining('Claude could not start on Discovery')
    }
  })
  expect(JSON.stringify(response)).not.toContain('scope_denied')
  expect(host.launch).not.toHaveBeenCalled()
  expect(host.savedRun()).toBeNull()
}, 60_000)
