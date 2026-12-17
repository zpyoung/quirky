import { describe, expect, it, vi } from 'vitest'
import type { LocalModuleActivationPlan } from '../../shared/local-modules/activation-plan'
import type { ActivationExecution } from './activation-executors'
import {
  createIsolatedBuildExecutor,
  type IsolatedBuildDeps,
  type IsolatedBuildSpawn
} from './isolated-build'

const DIGEST = 'd'.repeat(64)
const COMMIT = 'a'.repeat(40)
const PLAN: LocalModuleActivationPlan = {
  version: 1,
  id: '1'.repeat(64),
  installedBuild: 'b'.repeat(64),
  graphRevision: 3,
  sources: [
    {
      bindingId: 'binding-1',
      epoch: 1,
      digests: [
        { id: 'src/main/a.ts', digest: DIGEST },
        { id: 'src/renderer/src/w.ts?worker', digest: DIGEST }
      ]
    }
  ],
  groups: [],
  action: 'isolated-build',
  consent: ['privileged-code'],
  automatic: false
}

function execution(overrides: Partial<ActivationExecution> = {}) {
  const commit = vi.fn()
  const value: ActivationExecution = {
    plan: PLAN,
    groups: [],
    builds: new Map(),
    isCurrent: () => true,
    commit,
    ...overrides
  }
  return { value, commit }
}

function setup(spawnResult: { exitCode: number | null; timedOut: boolean }, lines: string[] = []) {
  const requests: IsolatedBuildSpawn[] = []
  const written: unknown[] = []
  const report = vi.fn()
  const deps: IsolatedBuildDeps = {
    fileExists: () => true,
    nodePath: '/app/node',
    installedCommit: COMMIT,
    sourceRoot: (bindingId) => (bindingId === 'binding-1' ? '/checkout' : undefined),
    outputDir: (planId) => `/out/${planId.slice(0, 4)}`,
    writeOverlayManifest: async (_path, overlays) => {
      written.push(overlays)
    },
    spawn: async (request) => {
      requests.push(request)
      for (const line of lines) {
        request.onLine(line)
      }
      return spawnResult
    },
    report,
    readGitHead: async () => COMMIT
  }
  return { deps, requests, written, report }
}

describe('createIsolatedBuildExecutor', () => {
  it('launches the script with argv for the plan and never commits the live graph', async () => {
    const { deps, requests, written } = setup({ exitCode: 0, timedOut: false })
    const { value, commit } = execution()

    await expect(createIsolatedBuildExecutor(deps)(value)).resolves.toEqual({ ok: true })

    expect(commit).not.toHaveBeenCalled()
    expect(written).toEqual([[{ id: 'src/main/a.ts', root: '/checkout', digest: DIGEST }]])
    expect(requests).toHaveLength(1)
    expect(requests[0].command).toBe('/app/node')
    expect(requests[0].args).toEqual([
      '/checkout/config/scripts/local-modules-isolated-build.mjs',
      '--baseline',
      '/checkout',
      '--overlay',
      `/out/${PLAN.id.slice(0, 4)}/overlay.json`,
      '--out',
      `/out/${PLAN.id.slice(0, 4)}`,
      '--plan',
      PLAN.id,
      '--installed-commit',
      COMMIT,
      '--launch'
    ])
  })

  it('refuses a stale plan without writing or spawning', async () => {
    const { deps, requests, written } = setup({ exitCode: 0, timedOut: false })
    const { value, commit } = execution({ isCurrent: () => false })

    const outcome = await createIsolatedBuildExecutor(deps)(value)

    expect(outcome).toMatchObject({ ok: false })
    expect(requests).toEqual([])
    expect(written).toEqual([])
    expect(commit).not.toHaveBeenCalled()
  })

  it('does not spawn when the plan goes stale while the manifest is written', async () => {
    const { deps, requests } = setup({ exitCode: 0, timedOut: false })
    let current = true
    deps.writeOverlayManifest = async () => {
      current = false
    }

    const outcome = await createIsolatedBuildExecutor(deps)(
      execution({ isCurrent: () => current }).value
    )

    expect(outcome).toMatchObject({ ok: false })
    expect(requests).toEqual([])
  })

  it('maps a script failure to the remedy it printed and streams progress', async () => {
    const { deps, report } = setup({ exitCode: 2, timedOut: false }, [
      'materializing 1 overlay file(s)',
      'ISOLATED_BUILD_ERROR Baseline is at bbbb but the installed build is aaaa. Check out the installed commit.'
    ])

    const outcome = await createIsolatedBuildExecutor(deps)(execution().value)

    expect(outcome).toEqual({
      ok: false,
      reason: 'Baseline is at bbbb but the installed build is aaaa. Check out the installed commit.'
    })
    expect(report).toHaveBeenCalledWith('materializing 1 overlay file(s)')
  })

  it('reports a timeout and a bare exit code without a remedy line', async () => {
    const timedOut = await createIsolatedBuildExecutor(
      setup({ exitCode: null, timedOut: true }).deps
    )(execution().value)
    const bare = await createIsolatedBuildExecutor(setup({ exitCode: 9, timedOut: false }).deps)(
      execution().value
    )

    expect(timedOut).toMatchObject({ ok: false, reason: expect.stringContaining('timed out') })
    expect(bare).toMatchObject({ ok: false, reason: expect.stringContaining('code 9') })
  })

  it('refuses without spawning when no baseline matches the installed commit', async () => {
    const { deps, requests } = setup({ exitCode: 0, timedOut: false })
    deps.readGitHead = async () => 'b'.repeat(40)

    const outcome = await createIsolatedBuildExecutor(deps)(execution().value)

    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining('baseline') })
    expect(requests).toEqual([])
  })

  it('passes a chosen baseline and its digest manifest to the script', async () => {
    const { deps, requests } = setup({ exitCode: 0, timedOut: false })
    deps.chooseBaseline = async () => ({ checkout: '/baseline', digestManifest: '/digests.json' })

    await createIsolatedBuildExecutor(deps)(execution().value)

    expect(requests[0].args).toEqual(
      expect.arrayContaining(['--baseline', '/baseline', '--digest-manifest', '/digests.json'])
    )
  })

  it('refuses when a granted source has disappeared', async () => {
    const { deps, requests } = setup({ exitCode: 0, timedOut: false })
    deps.sourceRoot = () => undefined

    const outcome = await createIsolatedBuildExecutor(deps)(execution().value)

    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining('binding-1') })
    expect(requests).toEqual([])
  })

  it('runs the script from the baseline and refuses a baseline that lacks it', async () => {
    const { deps, requests, written } = setup({ exitCode: 0, timedOut: false })
    deps.chooseBaseline = async () => ({ checkout: '/old' })
    deps.fileExists = (path) => path !== '/old/config/scripts/local-modules-isolated-build.mjs'

    const outcome = await createIsolatedBuildExecutor(deps)(execution().value)

    expect(outcome).toMatchObject({
      ok: false,
      reason: expect.stringContaining('predates isolated builds')
    })
    expect(requests).toEqual([])
    expect(written).toEqual([])
  })

  it('passes each approved dependency as its own argument', async () => {
    const { deps, requests } = setup({ exitCode: 0, timedOut: false })
    deps.approvedDependencies = () => ['left-pad@1.3.0', '@scope/pkg']

    await createIsolatedBuildExecutor(deps)(execution().value)

    expect(requests[0].args).toEqual(
      expect.arrayContaining([
        '--approve-dependency',
        'left-pad@1.3.0',
        '--approve-dependency',
        '@scope/pkg'
      ])
    )
  })

  it('passes the owner abort signal to the spawner', async () => {
    const { deps, requests } = setup({ exitCode: 0, timedOut: false })
    const controller = new AbortController()
    deps.signal = controller.signal

    await createIsolatedBuildExecutor(deps)(execution().value)

    expect(requests[0].signal).toBe(controller.signal)
  })
})
