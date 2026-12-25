import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { startPluginWorker } from './plugin-host-process'
import { scopedPanelCaller, scopedToolCaller } from './plugin-command-invocation'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolResult } from '../../shared/plugins/plugin-tools'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { dispatchScopedSessionOperation } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'
import { dispatchScopedWorkspaceOperation } from './plugin-workspaces'
import { workspacesOwner } from './plugin-workspaces-owner'
import type { PluginSessionRuntime } from './plugin-session-runtime'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

it.each([
  ['panel', 'undelivered'],
  ['avatar', 'undelivered'],
  ['panel', 'unknown'],
  ['avatar', 'unknown'],
  ['panel', 'unknown-restart'],
  ['avatar', 'unknown-restart'],
  ['panel', 'unknown-live'],
  ['avatar', 'unknown-live']
] as const)(
  'restarts through the real plugin host and sessions owner using %s after %s and safely closes it',
  async (surface, failure) => {
    const root = await mkdtemp(join(tmpdir(), 'workstream-restart-host-'))
    const projectKey = 'folder:restart-proof'
    const goal = 'Give me a plain-text weekly summary.'
    const owner = { kind: 'desktop', subject: 'owner' } as const
    const avatar = { kind: 'avatar', subject: 'avatar' } as const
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
      consentFingerprint: 'restart-proof',
      projectScopes: [projectKey]
    }
    const homePath = join(root, 'plugin-workspaces', source.pluginKey, 'weekly-summary')
    const sessions = new Map<string, { title: string; active: boolean }>()
    const launches: string[] = []
    const launchIds: string[] = []
    const stops: string[] = []
    const logs: string[] = []
    let unknownLaunches = failure === 'undelivered' ? 0 : failure === 'unknown-restart' ? 2 : 1
    const sessionHost: PluginSessionRuntime = {
      async call(method, raw) {
        if (method === 'agent.launchReplay') {
          const params = z
            .object({
              operationId: z.string(),
              prompt: z.object({ text: z.string() })
            })
            .parse(raw)
          expect(params.prompt.text).toContain(goal)
          launchIds.push(params.operationId)
          expect([...sessions.values()].filter((session) => session.active)).toHaveLength(0)
          if (unknownLaunches > 0) {
            unknownLaunches -= 1
            if (failure === 'unknown-live') {
              sessions.set('unconfirmed-agent', { title: '', active: true })
            }
            return {
              ok: false,
              code: 'agent_session_operation_unknown',
              message: 'The launch outcome could not be confirmed.'
            }
          }
          const sessionId = `agent-${launches.length + 1}`
          launches.push(sessionId)
          sessions.set(sessionId, { title: '', active: true })
          return {
            ok: true,
            result: {
              outcome: { kind: 'terminal', handle: sessionId },
              worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
              receipt: {
                mode: 'terminal',
                preferred: 'terminal',
                reason: 'requested',
                detail: '.'
              },
              ...(failure === 'undelivered' && launches.length === 1
                ? { prompt: { delivery: 'submit', outcome: 'not-delivered' } }
                : {})
            }
          }
        }
        if (method === 'terminal.list') {
          return {
            ok: true,
            result: {
              terminals: [...sessions.entries()]
                .filter(([, session]) => session.active)
                .map(([sessionId, session]) => ({
                  handle: sessionId,
                  tabId: `tab-${sessionId}`,
                  ptyId: `pty-${sessionId}`,
                  ...(sessionId === 'unconfirmed-agent'
                    ? {}
                    : { quirkySessionId: sessionId, agentIdentity: 'claude' }),
                  worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
                  worktreePath: tmpdir(),
                  title: session.title,
                  writable: true
                }))
            }
          }
        }
        const params = z.object({ terminal: z.string(), title: z.string().optional() }).parse(raw)
        const session = sessions.get(params.terminal)
        if (method === 'terminal.agentStatus') {
          return {
            ok: true,
            result: {
              agentStatus: {
                isRunningAgent: params.terminal !== 'unconfirmed-agent' && Boolean(session?.active),
                status: 'idle'
              }
            }
          }
        }
        if (method === 'terminal.rename' && session) {
          session.title = params.title ?? ''
          return { ok: true, result: {} }
        }
        if (method === 'terminal.close' && session) {
          session.active = false
          stops.push(params.terminal)
          return { ok: true, result: {} }
        }
        throw new Error(`Unexpected session RPC: ${method}`)
      },
      chats: async () => [],
      unservedReason: async () => null,
      paneHandle: () => null,
      isAsleep: () => false,
      renameChat: async () => {},
      stopChat: async () => {},
      launchOutcome: async () => ({ status: 'unknown' })
    }
    // SAFETY: sessionsOwner reads only these store members with the injected session runtime.
    const store = {
      getSettings: () => ({ disabledTuiAgents: [] }),
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => ({
        tabsByWorktree: {
          [FLOATING_TERMINAL_WORKTREE_ID]: [...sessions.keys()].map((sessionId) => ({
            id: `tab-${sessionId}`,
            ptyId: `pty-${sessionId}`,
            startupCwd: homePath
          }))
        }
      })
    } as never
    // SAFETY: only workspace path lookup reaches the runtime; session RPCs use the injected host.
    const runtime = { showTerminalWorkspaceLaunchScope: async () => ({}) } as never
    let sessionOwner = sessionsOwner(store, runtime, root, sessionHost)
    const workspaceOwner = workspacesOwner(store, runtime, root)
    const leases = new PluginExecutionLeaseRegistry()
    const catalog = async () => ({
      projects: [],
      repos: [],
      folders: [{ id: 'restart-proof', name: 'Restart proof', projectGroupId: null }],
      worktrees: [],
      groups: []
    })
    let worker: Awaited<ReturnType<typeof startPluginWorker>> | undefined
    try {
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
            '@quirky/plugin-sdk/effect-receipts': resolve(
              'src/packages/plugin-sdk/effect-receipts.js'
            )
          },
          logLevel: 'silent'
        })
      ])
      worker = await startPluginWorker({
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
                  folders: [{ id: 'restart-proof', name: 'Restart proof', projectGroupId: null }],
                  worktrees: [],
                  groups: [],
                  detached: []
                }
                break
              case 'workspaces.createFolder':
              case 'workspaces.inspect':
                value = await dispatchScopedWorkspaceOperation(
                  source,
                  method,
                  raw,
                  catalog,
                  workspaceOwner,
                  () => scope?.check()
                )
                break
              case 'sessions.launch':
              case 'sessions.list':
              case 'sessions.inspect':
              case 'sessions.stop':
                value = await dispatchScopedSessionOperation(
                  source,
                  method,
                  raw,
                  catalog,
                  sessionOwner,
                  leases,
                  () => scope?.check()
                )
                break
              default:
                throw new Error(`Unexpected host call: ${method}`)
            }
            scope?.check()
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
      const handle = worker
      const call = async (
        name: string,
        input: Record<string, string | number | boolean | string[]> = {}
      ) => {
        const args = { method: 'call', projectKey, name, input }
        return toolResult.parse(
          await handle.invokeCommand(
            'tools.dispatch',
            args,
            scopedToolCaller(source, 'tools.dispatch', args, avatar)
          )
        )
      }
      const created = z
        .object({ ok: z.literal(true), value: z.object({ id: z.string() }) })
        .parse(await call('workstreams_create', { name: 'Weekly summary', goal }))
      const id = created.value.id
      const read = async () => {
        const args = { projectKey, view: 'detail', workstreamId: id }
        return z
          .object({
            workstream: z.object({
              status: z.string(),
              revision: z.number(),
              orchestratorSessionId: z.string().nullable(),
              stopReason: z.string().nullable()
            })
          })
          .parse(
            await handle.invokeCommand(
              'panel.read',
              args,
              scopedPanelCaller(source, 'panel.read', args, owner)
            )
          ).workstream
      }
      await expect.poll(async () => (await read()).status, { timeout: 10_000 }).toBe('stopped')
      expect(launchIds).toHaveLength(1)
      if (failure !== 'undelivered') {
        expect(await read()).toMatchObject({
          orchestratorSessionId: null,
          stopReason: expect.stringContaining('startup could not be confirmed')
        })
        expect(launches).toHaveLength(0)
      }
      sessionOwner = sessionsOwner(store, runtime, root, sessionHost)
      if (failure === 'unknown-live') {
        const stopped = await read()
        expect(
          await call('workstreams_restart', { id, expectedRevision: stopped.revision })
        ).toMatchObject({
          ok: false,
          code: 'restart_failed',
          message: expect.stringContaining('unrecognized agent')
        })
        expect(launchIds).toHaveLength(1)
        expect([...sessions.values()].filter((session) => session.active)).toHaveLength(1)
        await sessionHost.call('terminal.close', { terminal: 'unconfirmed-agent' })
      }
      if (failure === 'unknown-restart') {
        const stopped = await read()
        expect(
          await call('workstreams_restart', { id, expectedRevision: stopped.revision })
        ).toMatchObject({ ok: false, code: 'restart_failed' })
        expect(launchIds).toHaveLength(2)
        expect(launches).toHaveLength(0)
        expect(await read()).toMatchObject({ status: 'stopped' })
        sessionOwner = sessionsOwner(store, runtime, root, sessionHost)
      }
      const replacementId = failure === 'undelivered' ? 'agent-2' : 'agent-1'
      const stopped = await read()
      const restartArgs = {
        projectKey,
        action: 'workstream.restart',
        payload: { workstreamId: id, expectedRevision: stopped.revision }
      }
      if (surface === 'panel') {
        expect(
          await handle.invokeCommand(
            'panel.action',
            restartArgs,
            scopedPanelCaller(source, 'panel.action', restartArgs, owner)
          ),
          logs.join('\n')
        ).toMatchObject({ ok: true, sessionId: replacementId })
      } else {
        expect(
          await call('workstreams_restart', { id, expectedRevision: stopped.revision }),
          logs.join('\n')
        ).toMatchObject({ ok: true, value: { sessionId: replacementId } })
      }
      if (failure === 'undelivered') {
        expect(stops).toContain('agent-1')
      }
      expect([...sessions.values()].filter((session) => session.active)).toHaveLength(1)
      expect(
        await sessionOwner.list(
          source.pluginKey,
          { projectKey },
          { worktreeIds: [], folderIds: [] }
        )
      ).toMatchObject({
        sessions: [{ sessionId: replacementId, state: 'idle', unavailable: null }]
      })
      expect(await read()).toMatchObject({
        status: 'active',
        orchestratorSessionId: replacementId,
        stopReason: null
      })
      expect(
        await call('workstreams_restart', { id, expectedRevision: stopped.revision })
      ).toMatchObject({ ok: false, code: 'stale_revision' })
      const active = await read()
      expect(
        await call('workstreams_restart', { id, expectedRevision: active.revision })
      ).toMatchObject({ ok: false, code: 'coordinator_unavailable' })
      expect(launches).toHaveLength(failure === 'undelivered' ? 2 : 1)
      expect(launchIds).toHaveLength(failure === 'unknown-restart' ? 3 : 2)
      expect(new Set(launchIds).size).toBe(launchIds.length)
      const preview = z
        .object({ ok: z.literal(true), value: z.object({ previewId: z.string() }) })
        .parse(await call('workstreams_close_preview', { id }))
      expect(
        await call('workstreams_close_commit', {
          id,
          previewId: preview.value.previewId,
          removeMemberKeys: []
        })
      ).toMatchObject({ ok: true, value: { status: 'archived' } })
      expect(stops).toContain(replacementId)
      expect([...sessions.values()].filter((session) => session.active)).toHaveLength(0)
      expect(await read()).toMatchObject({ status: 'archived' })
      const stored = new WorkstreamsDb(join(root, 'workstreams.db'))
      try {
        expect(stored.getWorkstream(projectKey, id)).toMatchObject({
          goal,
          status: 'archived',
          orchestratorRestartCount: failure === 'unknown-restart' ? 2 : 1
        })
      } finally {
        stored.close()
      }
    } finally {
      await worker?.dispose()
      await rm(root, { recursive: true, force: true })
    }
  },
  30_000
)
