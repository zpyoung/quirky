import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolResult } from '../../shared/plugins/plugin-tools'
import { scopedToolCaller } from './plugin-command-invocation'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { startPluginWorker } from './plugin-host-process'

const NAME = "WRK2-32: Copy a day's summary as plain text"
const GOAL = "WRK2-32: Copy a day's summary as plain text with one button."

it('starts the coordinator of a workstream a Claude created with launchOrchestrator false, through the real plugin host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workstream-first-start-'))
  const projectKey = 'project:github:zpyoung/workday-digest-service'
  const owner = { kind: 'desktop', subject: 'owner' } as const
  const manifest = pluginManifestSchema.parse(
    JSON.parse(
      (await readFile(resolve('plugins/workstreams/quirky-plugin.json'), 'utf8')).replace(
        '__FIRST_V2_HOST__',
        '2.0.0'
      )
    )
  )
  const source: ValidDiscoveredPlugin = {
    manifest,
    pluginKey: 'quirky.workstreams',
    rootDir: root,
    isDev: false,
    contentHash: null,
    consentFingerprint: 'first-start',
    projectScopes: [projectKey]
  }
  const homeWorkspaceId = 'quirky.workstreams:folder:wrk2-32-copy-a-day-s-summary-as-plain-text'
  const launches: unknown[] = []
  const logs: string[] = []

  await Promise.all([
    build({
      entryPoints: [resolve('src/main/plugins/plugin-host-entry.ts')],
      outfile: join(root, 'host.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    }),
    build({
      entryPoints: [resolve('plugins/workstreams/src/worker.ts')],
      outfile: join(root, 'worker.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      alias: {
        '@quirky/plugin-sdk': resolve('src/packages/plugin-sdk/worker.js'),
        '@quirky/plugin-sdk/paired-text': resolve('src/packages/plugin-sdk/paired-text.js'),
        '@quirky/plugin-sdk/effect-receipts': resolve('src/packages/plugin-sdk/effect-receipts.js')
      },
      logLevel: 'silent'
    })
  ])

  const worker = await startPluginWorker({
    pluginId: source.pluginKey,
    rootDir: root,
    mainEntry: 'worker.mjs',
    entryPath: join(root, 'host.cjs'),
    grantedCapabilities: manifest.capabilities.map((capability) => capability.kind),
    prepare: {
      activationId: randomUUID(),
      commands: [
        ...manifest.contributes.commands.map((command) => command.id),
        ...(manifest.contributes.provides ?? []).map((provider) => provider.handler)
      ],
      events: [],
      contracts: manifest.requires ?? {}
    },
    log: (_level, line) => logs.push(line),
    executeHostCall: async (method, raw, scope) => {
      try {
        scope?.check()
        let value: unknown
        switch (method) {
          case 'profile.directory':
            value = { path: root }
            break
          case 'projects.catalog':
            value = {
              approved: [projectKey],
              projects: [],
              repos: [],
              folders: [],
              worktrees: [],
              groups: [],
              detached: []
            }
            break
          case 'workspaces.createFolder':
            value = {
              status: 'created',
              workspaceId: homeWorkspaceId,
              path: join(root, 'home'),
              hostId: 'local',
              createdFiles: []
            }
            break
          case 'workspaces.inspect':
            value = {
              exists: true,
              reachable: true,
              kind: 'folder',
              branch: null,
              headOid: null,
              dirty: null,
              dirtyPaths: [],
              unpushedCommits: null,
              merged: null,
              activeSessions: launches.length
            }
            break
          case 'sessions.list':
            value = {
              sessions: launches.map(() => ({
                sessionId: 'coordinator',
                workspaceId: homeWorkspaceId,
                workspaceName: NAME,
                agent: 'claude',
                title: `${NAME} · Orchestrator`,
                state: 'active',
                unavailable: null
              }))
            }
            break
          case 'sessions.inspect':
            value = {
              found: true,
              state: 'active',
              workspaceId: homeWorkspaceId,
              hostId: 'local',
              waitingReason: null
            }
            break
          case 'sessions.launch':
            launches.push(raw)
            value = {
              status: 'started',
              sessionId: 'coordinator',
              surface: 'chat',
              agent: 'claude',
              model: null,
              startedAt: new Date().toISOString()
            }
            break
          default:
            throw new Error(`Unexpected host call: ${method}`)
        }
        return { ok: true, value }
      } catch (error) {
        return {
          ok: false,
          code: 'action_failed',
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  })
  const call = async (name: string, input: unknown) => {
    const args = { method: 'call', projectKey, name, input }
    const result = toolResult.parse(
      await worker.invokeCommand(
        'tools.dispatch',
        args,
        scopedToolCaller(source, 'tools.dispatch', args, owner)
      )
    )
    expect(result, logs.join('\n')).toMatchObject({ ok: true })
    return result
  }
  const show = async (id: string) =>
    z
      .object({
        value: z.object({ revision: z.number(), orchestratorSessionId: z.string().nullable() })
      })
      .parse(await call('workstreams_show', { id })).value

  try {
    // the round-31 create call, without its two initialRepos
    const created = z.object({ value: z.object({ id: z.string() }) }).parse(
      await call('workstreams_create', {
        name: NAME,
        goal: GOAL,
        operationId: 'wrk2-32-create-1',
        launchOrchestrator: false,
        orchestratorAgent: 'claude'
      })
    ).value
    const before = await show(created.id)
    expect(before.orchestratorSessionId).toBeNull()
    expect(launches).toEqual([])

    const restarted = await call('workstreams_restart', {
      id: created.id,
      expectedRevision: before.revision
    })
    expect(JSON.stringify(restarted)).not.toContain('still starting')
    expect(launches).toEqual([
      expect.objectContaining({
        projectKey,
        workspaceId: homeWorkspaceId,
        title: `${NAME} · Orchestrator`,
        prompt: GOAL
      })
    ])
    expect((await show(created.id)).orchestratorSessionId).toBe('coordinator')
  } finally {
    await worker.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
