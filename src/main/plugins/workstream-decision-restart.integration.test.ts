import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { WorkstreamLifecycle } from '../../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolResult } from '../../shared/plugins/plugin-tools'
import { scopedToolCaller } from './plugin-command-invocation'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { startPluginWorker } from './plugin-host-process'
import {
  dispatchScopedOwnerApproval,
  PluginOwnerApprovalBroker,
  type OwnerApprovalsPort
} from './plugin-owner-approvals'

it('asks a still-open workstream question again once after the host restarts, and never an answered one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workstream-decision-restart-'))
  const projectKey = 'folder:weekly-digest'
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
    consentFingerprint: 'decision-restart',
    projectScopes: [projectKey]
  }
  const seeded = new WorkstreamsDb(join(root, 'workstreams.db'))
  const created = await new WorkstreamLifecycle(seeded, {}).create({
    operationId: 'create',
    projectKey,
    name: 'Compare weeks',
    liaisonEnabled: false,
    launchOrchestrator: false
  })
  seeded.close()
  if (created.status !== 'created') {
    throw new Error('Could not create test workstream')
  }
  const workstreamId = created.workstream.id
  // what reached Needs you, per host run: the port Needs you hangs off the broker
  const shown: string[][] = []
  const port: OwnerApprovalsPort = {
    onSubmit: (_pluginKey, _approvalId, params) => {
      shown.at(-1)?.push(params.correlationId)
    },
    onWithdraw: () => true
  }
  const logs: string[] = []
  let checkpoint: unknown = null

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

  const startHost = async (broker: PluginOwnerApprovalBroker) => {
    shown.push([])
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
                folders: [{ id: 'weekly-digest', name: 'Weekly digest', projectGroupId: null }],
                worktrees: [],
                groups: [],
                detached: []
              }
              break
            case 'ownerApprovals.submit':
            case 'ownerApprovals.withdraw':
            case 'ownerApprovals.changes':
              value = await dispatchScopedOwnerApproval(source, method, raw, broker, port, () =>
                scope?.check()
              )
              break
            case 'jobs.checkpoint':
              checkpoint = z.object({ checkpoint: z.unknown() }).parse(raw).checkpoint
              value = {}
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
    const ask = async (question: string) => {
      const args = {
        method: 'call',
        projectKey,
        name: 'workstreams_decision_request',
        input: {
          id: workstreamId,
          question,
          options: [
            { id: 'counts', label: 'Change counts, total and per repo' },
            { id: 'categories', label: 'By category' }
          ]
        }
      }
      const result = toolResult.parse(
        await worker.invokeCommand(
          'tools.dispatch',
          args,
          scopedToolCaller(source, 'tools.dispatch', args, owner)
        )
      )
      expect(result, logs.join('\n')).toMatchObject({ ok: true })
      return z.object({ value: z.object({ decision: z.object({ id: z.string() }) }) }).parse(result)
        .value.decision.id
    }
    const tick = async () =>
      expect(
        await worker.invokeCommand(
          'job.tick',
          { lease: { jobId: 'workstreams-approval-sync', token: 'lease' }, job: { checkpoint } },
          // the host scopes a job to the plugin's granted projects
          { kind: 'job', subject: 'workstreams-approval-sync', projectKeys: [projectKey] }
        ),
        logs.join('\n')
      ).toEqual({ ok: true })
    return { worker, ask, tick }
  }

  const subject = (correlationId: string) => ({
    pluginKey: source.pluginKey,
    projectKey,
    correlationId
  })
  const answer = (broker: PluginOwnerApprovalBroker, correlationId: string) =>
    expect(
      broker.resolve({ ...subject(correlationId), optionId: 'counts', actor: 'desktop' })
    ).toMatchObject({ ok: true })
  const decisionStates = () => {
    const db = new WorkstreamsDb(join(root, 'workstreams.db'))
    try {
      return Object.fromEntries(
        (db.getWorkstream(projectKey, workstreamId)?.decisions ?? []).map((d) => [d.id, d.state])
      )
    } finally {
      db.close()
    }
  }

  let host: Awaited<ReturnType<typeof startHost>> | undefined
  try {
    const before = new PluginOwnerApprovalBroker()
    host = await startHost(before)
    const open = await host.ask('What should the week page compare?')
    const answered = await host.ask('Which days should be compared?')
    await host.tick()
    expect(shown[0]).toEqual([open, answered])
    answer(before, answered)
    await host.tick()
    expect(decisionStates()).toEqual({ [open]: 'waiting-on-you', [answered]: 'settled' })

    await host.worker.dispose()
    host = undefined
    const after = new PluginOwnerApprovalBroker()
    host = await startHost(after)
    // needsYou.answer refuses an item whose broker status is unknown
    expect(after.status(subject(open))).toBe('unknown')

    await host.tick()
    expect(after.status(subject(open))).toBe('pending')
    expect(after.status(subject(answered))).toBe('unknown')
    expect(shown[1]).toEqual([open])
    await host.tick()
    expect(shown[1]).toEqual([open])

    answer(after, open)
    await host.tick()
    expect(decisionStates()).toEqual({ [open]: 'settled', [answered]: 'settled' })
    await host.tick()
    expect(shown[1]).toEqual([open])
  } finally {
    await host?.worker.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
