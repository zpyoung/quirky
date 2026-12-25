import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { REQUIREMENTS_MAX } from '../../shared/fork-heimdall-objective/requirement-id'
import {
  requirementVerdictsResult,
  type RequirementVerdictsResult
} from '../../shared/plugins/requirement-verdicts'
import type { PluginWorkerHandle } from './plugin-host-process'
import { PluginWorkerManager, type PluginWorkerSpawnSpec } from './plugin-worker-manager'

type LogEntry = {
  at: number
  level: 'info' | 'warn' | 'error'
  line: string
}

const pluginRoots: string[] = []
const managers: PluginWorkerManager[] = []
let bundleRoot = ''
let hostEntryPath = ''

function createStateNotifications(): {
  notify: () => void
  waitFor: (predicate: () => boolean, description: string, timeoutMs?: number) => Promise<void>
} {
  const listeners = new Set<() => void>()
  return {
    notify: () => {
      for (const listener of listeners) {
        listener()
      }
    },
    waitFor: (predicate, description, timeoutMs = 10_000) => {
      if (predicate()) {
        return Promise.resolve()
      }
      return new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          listeners.delete(check)
          reject(new Error(`timed out waiting for ${description}`))
        }, timeoutMs)
        const check = (): void => {
          if (!predicate()) {
            return
          }
          clearTimeout(timeout)
          listeners.delete(check)
          resolve()
        }
        listeners.add(check)
      })
    }
  }
}

beforeAll(async () => {
  bundleRoot = await mkdtemp(join(tmpdir(), 'quirky-plugin-host-bundle-'))
  hostEntryPath = join(bundleRoot, 'plugin-host-entry.cjs')
  await build({
    entryPoints: [join(process.cwd(), 'src', 'main', 'plugins', 'plugin-host-entry.ts')],
    outfile: hostEntryPath,
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    sourcemap: false,
    logLevel: 'silent'
  })
}, 30_000)

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.disposeAll()))
  await Promise.all(pluginRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

afterAll(async () => {
  if (bundleRoot) {
    await rm(bundleRoot, { recursive: true, force: true })
  }
})

async function createPluginSpec(
  source = `export default function activate(quirky) { quirky.commands.register('run', async () => ({ ok: true })); }`
): Promise<PluginWorkerSpawnSpec> {
  const rootDir = await mkdtemp(join(tmpdir(), 'quirky-plugin-supervision-'))
  pluginRoots.push(rootDir)
  await writeFile(join(rootDir, 'main.mjs'), source)
  return {
    pluginKey: 'quirky-samples.supervision',
    rootDir,
    mainEntry: 'main.mjs',
    grantedCapabilities: []
  }
}

const PROJECT = 'project:service'
const digest = (index: number) => index.toString(16).padStart(64, 'a')

/** Every requirement an objective can have, each with a review that no longer counts. */
const largestVerdicts: RequirementVerdictsResult = {
  state: 'ok',
  objectiveId: 'watcher-1',
  workspaceId: 'worktree:repo::/src/main',
  status: 'approved',
  revision: 3,
  sourceDigest: digest(0),
  changePending: true,
  sourceChanged: true,
  asOfMs: 1_797_082_800_000,
  workspaceRead: 'yes',
  requirements: Array.from({ length: REQUIREMENTS_MAX }, (_, index) => ({
    id: `R${index + 1}`,
    digest: digest(index),
    required: true,
    planned: 'outdated',
    verdict: 'unverified',
    recorded: 'unverified',
    late: false,
    applicability: 'stale',
    reasons: [
      'input_changed',
      'test_changed',
      'config_changed',
      'environment_changed',
      'requirement_changed',
      'attempt_superseded'
    ],
    inputDigest: digest(index),
    evidenceId: digest(index),
    tested: {
      inputDigest: digest(index),
      testDigest: digest(index),
      verifierDigest: digest(index),
      environment: 'darwin-arm64',
      observedAtMs: 1_797_079_200_000
    }
  }))
}

describe('real plugin worker supervision', () => {
  it('terminates and supervises a live worker that disconnects IPC', async () => {
    const spec = await createPluginSpec(`
      export default function activate(quirky) {
        quirky.commands.register('disconnect', async () => {
          process.removeAllListeners('disconnect')
          setInterval(() => {}, 1_000)
          process.disconnect?.()
          await new Promise(() => {})
        })
      }
    `)
    const notifications = createStateNotifications()
    const manager = new PluginWorkerManager({
      entryPath: hostEntryPath,
      executeHostCall: async () => ({ ok: true, value: null }),
      log: () => vi.fn(),
      onWorkerStateChange: notifications.notify,
      onWorkerGone: vi.fn()
    })
    managers.push(manager)

    const worker = await manager.ensureActive(spec)
    const command = worker.invokeCommand('disconnect')

    await expect(command).rejects.toThrow('disconnected')
    await notifications.waitFor(
      () => manager.runState(spec.pluginKey) === 'restarting',
      'disconnected worker to enter supervised backoff'
    )
    expect(manager.restartCount(spec.pluginKey)).toBe(1)
  })

  it('restarts forced exits with 500/2000/5000ms backoff, then stays errored', async () => {
    const spec = await createPluginSpec()
    const notifications = createStateNotifications()
    const logs: LogEntry[] = []
    const manager = new PluginWorkerManager({
      entryPath: hostEntryPath,
      executeHostCall: async () => ({ ok: true, value: null }),
      log: (_pluginKey) => (level, line) => logs.push({ at: performance.now(), level, line }),
      onWorkerStateChange: notifications.notify,
      onWorkerGone: vi.fn()
    })
    managers.push(manager)

    let current: PluginWorkerHandle = await manager.ensureActive(spec)
    expect(current.commands).toContain('run')
    expect(manager.runState(spec.pluginKey)).toBe('running')

    for (const [index, delayMs] of [500, 2_000, 5_000].entries()) {
      const exited = current
      exited.kill()
      await notifications.waitFor(
        () =>
          manager.runState(spec.pluginKey) === 'restarting' &&
          manager.restartCount(spec.pluginKey) === index + 1,
        `restart ${index + 1} to enter backoff`
      )
      const restartLog = logs.find((entry) =>
        entry.line.includes(`restart ${index + 1} in ${delayMs}ms`)
      )
      expect(restartLog?.level).toBe('warn')

      current = await manager.ensureActive(spec)

      expect(current).not.toBe(exited)
      expect(manager.runState(spec.pluginKey)).toBe('running')
      expect(performance.now() - restartLog!.at).toBeGreaterThanOrEqual(delayMs - 25)
    }

    current.kill()
    await notifications.waitFor(
      () => manager.runState(spec.pluginKey) === 'errored',
      'fourth forced exit to become terminally errored'
    )

    expect(manager.restartCount(spec.pluginKey)).toBe(3)
    expect(
      logs.some((entry) => entry.level === 'error' && entry.line.includes('marked errored'))
    ).toBe(true)
    await expect(manager.ensureActive(spec)).rejects.toThrow('errored after repeated failures')
  }, 45_000)
})

describe('one large answer', () => {
  it('hands the verdicts of the largest objective to a plugin worker whole', async () => {
    const spec = await createPluginSpec(`export default {
      prepare(registry) {
        registry.command('show', (ctx, input) => ctx.approvedRequirements.verdicts(input))
      }
    }`)
    const executeHostCall = vi.fn(
      async (_pluginKey: string, _method: string, _params: unknown) => ({
        ok: true as const,
        value: largestVerdicts
      })
    )
    const manager = new PluginWorkerManager({
      entryPath: hostEntryPath,
      executeHostCall,
      log: () => vi.fn(),
      onWorkerStateChange: vi.fn(),
      onWorkerGone: vi.fn()
    })
    managers.push(manager)
    const worker = await manager.ensureActive({
      ...spec,
      grantedCapabilities: ['projects:read', 'approvedRequirements:read'],
      prepare: {
        activationId: '8af5c05e-8750-4314-bfc0-9269cd1e4542',
        commands: ['show'],
        events: [],
        contracts: {
          commands: 1,
          projects: 1,
          invocation: 1,
          approvedRequirements: 1,
          'approvedRequirements.verdicts': 1
        }
      }
    })
    const input = { projectKey: PROJECT, objectiveId: 'watcher-1' }
    const answer = requirementVerdictsResult.parse(
      await worker.invokeCommand('show', input, {
        kind: 'desktop',
        subject: 'owner',
        projectKeys: [PROJECT]
      })
    )

    expect(answer).toEqual(largestVerdicts)
    expect(executeHostCall.mock.calls[0]?.slice(0, 3)).toEqual([
      spec.pluginKey,
      'approvedRequirements.verdicts',
      input
    ])
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(160 * 1024)
  })
})
