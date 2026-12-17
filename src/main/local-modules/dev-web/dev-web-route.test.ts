import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  LocalModuleActivationGroup,
  LocalModuleActivationPlan
} from '../../../shared/local-modules/activation-plan'
import type { ActivationExecution } from '../activation-executors'
import type { IsolatedBuildSpawn } from '../isolated-build'
import { createDevWebRoute, type DevWebRouteDeps } from './dev-web-route'
import type { DevWebServerDeps, DevWebServerHandle } from './dev-web-server'

const DIGEST = 'd'.repeat(64)
const COMMIT = 'a'.repeat(40)

const PLAN: LocalModuleActivationPlan = {
  version: 1,
  id: '1'.repeat(64),
  installedBuild: 'b'.repeat(64),
  graphRevision: 3,
  sources: [
    { bindingId: 'binding-1', epoch: 1, digests: [{ id: 'src/main/a.ts', digest: DIGEST }] }
  ],
  groups: [],
  action: 'isolated-build',
  consent: ['privileged-code'],
  automatic: false
}

function group(moduleId: string): LocalModuleActivationGroup {
  return {
    moduleIds: [moduleId],
    action: 'isolated-build',
    reason: 'needs a separate build',
    chain: [],
    chains: [],
    owners: [],
    windows: [],
    services: [],
    stateAtRisk: [],
    missingCapabilities: [],
    alternatives: []
  }
}

function execution(moduleId: string, isCurrent: () => boolean = () => true) {
  const value: ActivationExecution = {
    plan: PLAN,
    groups: [group(moduleId)],
    builds: new Map(),
    isCurrent,
    commit: vi.fn()
  }
  return value
}

function setup(overrides: Partial<DevWebRouteDeps> = {}) {
  const spawned: IsolatedBuildSpawn[] = []
  const stop = vi.fn(async () => {})
  const started: DevWebServerDeps[] = []
  const report = vi.fn()
  const handle: DevWebServerHandle = {
    session: {
      sessionId: 's',
      origin: 'http://127.0.0.1:5555',
      issuedAt: 0,
      expiresAt: Date.now() + 60_000,
      hostPairing: { hostId: 'host-1', capabilities: [] }
    },
    entryUrl: 'http://127.0.0.1:5555/__dev-web/enter?token=t',
    stop
  }
  const deps: DevWebRouteDeps = {
    hostId: 'host-1',
    hostCapabilities: () => ['files'],
    isolatedBuild: {
      fileExists: () => true,
      nodePath: '/app/node',
      installedCommit: COMMIT,
      sourceRoot: () => '/checkout',
      prepareOutputDir: () => '/out/build',
      outputPath: () => '/out/build',
      writeOverlayManifest: async () => {},
      readGitHead: async () => COMMIT,
      readBaselineState: async () => ({ head: COMMIT, dirtyPaths: [] }),
      report: () => {},
      spawn: async (request) => {
        spawned.push(request)
        return { exitCode: 0, timedOut: false }
      }
    },
    readBuildRecord: async () => ({ appPath: '/out/build/source/out' }),
    locateBundle: async () => '/out/build/source/out/web',
    startServer: async (serverDeps) => {
      started.push(serverDeps)
      return handle
    },
    report,
    pollMs: 100,
    ...overrides
  }
  return { deps, spawned, started, stop, report }
}

describe('createDevWebRoute', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs the desktop build with launch for a plan without web modules', async () => {
    const { deps, spawned, started } = setup()

    await expect(createDevWebRoute(deps)(execution('src/main/a.ts'))).resolves.toEqual({ ok: true })

    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toContain('--launch')
    expect(spawned[0].args).not.toContain('--web')
    expect(started).toHaveLength(0)
  })

  it('builds a web plan without launching and serves the bundle on loopback', async () => {
    const { deps, spawned, started, report } = setup()

    await expect(
      createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))
    ).resolves.toEqual({ ok: true })

    expect(spawned[0].args).not.toContain('--launch')
    expect(spawned[0].args).toContain('--web')
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({
      bundleDir: '/out/build/source/out/web',
      planId: PLAN.id,
      hostPairing: { hostId: 'host-1', capabilities: ['files'] }
    })
    expect(started[0].bindHost).toBeUndefined()
    expect(report).toHaveBeenCalledWith(expect.stringContaining('127.0.0.1'))
  })

  it('serves the bundle the build wrote because reading the record never recreates the directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qdw-'))
    try {
      const outDir = join(root, 'build')
      const bundle = join(outDir, 'web')
      const base = setup().deps
      const { deps, started } = setup({
        readBuildRecord: undefined,
        locateBundle: undefined,
        isolatedBuild: {
          ...base.isolatedBuild,
          // mirrors the desktop implementation, which empties the directory on every prepare
          prepareOutputDir: () => {
            rmSync(outDir, { recursive: true, force: true })
            mkdirSync(outDir, { recursive: true })
            return outDir
          },
          outputPath: () => outDir,
          spawn: async () => {
            mkdirSync(bundle, { recursive: true })
            writeFileSync(join(bundle, 'index.html'), '<html></html>')
            writeFileSync(
              join(outDir, 'isolated-build.json'),
              JSON.stringify({ appPath: outDir, webBundle: bundle })
            )
            return { exitCode: 0, timedOut: false }
          }
        }
      })

      await expect(
        createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))
      ).resolves.toEqual({ ok: true })

      expect(started[0].bundleDir).toBe(bundle)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses a host missing required capabilities before building or serving', async () => {
    const { deps, spawned, started } = setup({ requiredCapabilities: () => ['terminal'] })

    const outcome = await createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))

    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining('terminal') })
    expect(spawned).toHaveLength(0)
    expect(started).toHaveLength(0)
  })

  it('stops the server once the plan goes stale', async () => {
    vi.useFakeTimers()
    let current = true
    const { deps, stop } = setup()

    await createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx', () => current))
    await vi.advanceTimersByTimeAsync(200)
    expect(stop).not.toHaveBeenCalled()

    current = false
    await vi.advanceTimersByTimeAsync(200)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stops the server when the owner aborts', async () => {
    const controller = new AbortController()
    const { deps, stop } = setup({ signal: controller.signal })

    await createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))
    controller.abort()

    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('fails without a server when the build has no web bundle', async () => {
    const { deps, started } = setup({ locateBundle: async () => undefined })

    const outcome = await createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))

    expect(outcome.ok).toBe(false)
    expect(started).toHaveLength(0)
  })

  it('serves the web bundle named by the build record', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dev-web-route-'))
    try {
      mkdirSync(join(root, 'web'))
      writeFileSync(join(root, 'web', 'index.html'), '<html></html>')
      const { deps, started } = setup({
        locateBundle: undefined,
        readBuildRecord: async () => ({ appPath: root, webBundle: join(root, 'web') })
      })

      await expect(
        createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))
      ).resolves.toEqual({ ok: true })

      expect(started[0].bundleDir).toBe(join(root, 'web'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails when the record names no web bundle', async () => {
    const { deps, started } = setup({
      locateBundle: undefined,
      readBuildRecord: async () => ({ appPath: '/out/build/source/out' })
    })

    const outcome = await createDevWebRoute(deps)(execution('src/renderer/src/web/page.tsx'))

    expect(outcome.ok).toBe(false)
    expect(started).toHaveLength(0)
  })
})
