import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SkillDiscoveryResult, SkillDiscoveryTarget } from '../../../shared/skills'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

const discoverSkillsForRuntimeTarget = vi.hoisted(() =>
  vi.fn<
    (
      runtimeTarget: RuntimeClientTarget,
      target?: SkillDiscoveryTarget
    ) => Promise<SkillDiscoveryResult>
  >()
)

vi.mock('@/runtime/runtime-skills-client', () => ({ discoverSkillsForRuntimeTarget }))

const {
  discoverInstalledAgentSkills,
  getRuntimeScopedSkillDiscoveryKey,
  getSkillDiscoveryTargetKey,
  invalidateInstalledAgentSkillDiscovery,
  resetSkillDiscoveryCacheForTests
} = await import('./installed-agent-skill-discovery')

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const remote = (environmentId: string): RuntimeClientTarget => ({
  kind: 'environment',
  environmentId
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function result(scannedAt: number): SkillDiscoveryResult {
  return { skills: [], sources: [], scannedAt }
}

const resolvedLocalProjectRuntime = {
  status: 'resolved' as const,
  runtime: {
    kind: 'local-host' as const,
    hostPlatform: 'darwin' as const,
    projectId: 'repo-1',
    reason: 'non-windows' as const,
    cacheKey: 'repo-1:local-host'
  }
}

afterEach(() => {
  resetSkillDiscoveryCacheForTests()
  discoverSkillsForRuntimeTarget.mockReset()
})

describe('installed agent skill discovery lifecycle', () => {
  it('does not let a pre-install scan repopulate invalidated cache state', async () => {
    const staleScan = deferred<SkillDiscoveryResult>()
    const freshScan = deferred<SkillDiscoveryResult>()
    const discover = discoverSkillsForRuntimeTarget
    discover.mockReturnValueOnce(staleScan.promise)
    discover.mockReturnValueOnce(freshScan.promise)
    const target = { names: ['computer-use'] }

    const staleRequest = discoverInstalledAgentSkills(false, target)
    invalidateInstalledAgentSkillDiscovery()
    const freshRequest = discoverInstalledAgentSkills(false, target)
    expect(discover).toHaveBeenCalledTimes(2)

    // Why: the stale scan must settle LAST — that is the only ordering where a
    // missing generation guard would overwrite the post-install result.
    freshScan.resolve(result(2))
    await expect(freshRequest).resolves.toEqual(result(2))
    staleScan.resolve(result(1))
    await expect(staleRequest).resolves.toEqual(result(1))

    await expect(discoverInstalledAgentSkills(false, target)).resolves.toEqual(result(2))
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('serves a warm cache unforced and rescans when forced', async () => {
    // Why: the focus listener and every "re-check" action force a refresh so a
    // skill installed outside Quirky is detected; a warm cache must not short it.
    const discover = discoverSkillsForRuntimeTarget
    discover.mockResolvedValueOnce(result(1))
    discover.mockResolvedValueOnce(result(2))

    await expect(discoverInstalledAgentSkills(false, undefined)).resolves.toEqual(result(1))
    await expect(discoverInstalledAgentSkills(false, undefined)).resolves.toEqual(result(1))
    expect(discover).toHaveBeenCalledTimes(1)

    await expect(discoverInstalledAgentSkills(true, undefined)).resolves.toEqual(result(2))
    expect(discover).toHaveBeenCalledTimes(2)
    await expect(discoverInstalledAgentSkills(false, undefined)).resolves.toEqual(result(2))
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('releases the pending slot so later forced refreshes rescan', async () => {
    // Why: without the settle-time cleanup the pending map grows forever and
    // every later forced refresh resolves the first, already-settled scan.
    const discover = discoverSkillsForRuntimeTarget
    discover.mockResolvedValueOnce(result(1))
    discover.mockResolvedValueOnce(result(2))
    discover.mockResolvedValueOnce(result(3))

    await expect(discoverInstalledAgentSkills(true, undefined)).resolves.toEqual(result(1))
    await expect(discoverInstalledAgentSkills(true, undefined)).resolves.toEqual(result(2))
    await expect(discoverInstalledAgentSkills(true, undefined)).resolves.toEqual(result(3))
    expect(discover).toHaveBeenCalledTimes(3)
  })

  it('collapses concurrent forced refreshes onto one scan', async () => {
    // Why: an install notification fans out to every mounted skill surface at
    // once; each forces a refresh and they must not serialize into N scans.
    const scan = deferred<SkillDiscoveryResult>()
    const discover = discoverSkillsForRuntimeTarget
    discover.mockReturnValue(scan.promise)

    const requests = [
      discoverInstalledAgentSkills(true, undefined),
      discoverInstalledAgentSkills(true, undefined),
      discoverInstalledAgentSkills(true, undefined)
    ]
    scan.resolve(result(1))

    await expect(Promise.all(requests)).resolves.toEqual([result(1), result(1), result(1)])
    expect(discover).toHaveBeenCalledTimes(1)
  })

  it('lets a superseded scan settle without evicting the newer pending scan', async () => {
    // Why: invalidation clears the pending map mid-flight, so the pre-install
    // scan must not tear down the post-install scan's dedup entry when it lands.
    const staleScan = deferred<SkillDiscoveryResult>()
    const freshScan = deferred<SkillDiscoveryResult>()
    const lateScan = deferred<SkillDiscoveryResult>()
    const discover = discoverSkillsForRuntimeTarget
    discover.mockReturnValueOnce(staleScan.promise)
    discover.mockReturnValueOnce(freshScan.promise)
    discover.mockReturnValueOnce(lateScan.promise)

    const staleRequest = discoverInstalledAgentSkills(false, undefined)
    invalidateInstalledAgentSkillDiscovery()
    const freshRequest = discoverInstalledAgentSkills(false, undefined)

    staleScan.resolve(result(1))
    await expect(staleRequest).resolves.toEqual(result(1))

    // The post-install scan is still in flight, so this must dedupe onto it
    // rather than start a third scan.
    const joinedRequest = discoverInstalledAgentSkills(false, undefined)
    expect(discover).toHaveBeenCalledTimes(2)

    freshScan.resolve(result(2))
    await expect(freshRequest).resolves.toEqual(result(2))
    await expect(joinedRequest).resolves.toEqual(result(2))
  })

  it('forwards only the inventory filters of a client target', async () => {
    const discover = discoverSkillsForRuntimeTarget
    discover.mockResolvedValue(result(1))

    await discoverInstalledAgentSkills(false, { runtime: 'host' })
    expect(discover).toHaveBeenLastCalledWith(LOCAL, undefined)

    await discoverInstalledAgentSkills(false, {
      projectRuntime: resolvedLocalProjectRuntime,
      names: [' Orchestration ']
    })
    expect(discover).toHaveBeenLastCalledWith(LOCAL, { names: ['orchestration'] })
  })

  it('keys every client host target as the host', () => {
    expect(getSkillDiscoveryTargetKey(undefined)).toBe('host')
    expect(getSkillDiscoveryTargetKey({ runtime: 'host' })).toBe('host')
    expect(getSkillDiscoveryTargetKey({ projectRuntime: resolvedLocalProjectRuntime })).toBe('host')
  })

  it('normalizes effective filters into local, project, and environment keys', () => {
    const target = {
      projectRuntime: resolvedLocalProjectRuntime,
      names: [' Computer-Use ', 'orchestration', 'computer-use'],
      sourceKinds: ['home' as const]
    }
    const normalizedFilters = [['computer-use', 'orchestration'], ['home']]

    expect(getSkillDiscoveryTargetKey(target)).toBe(JSON.stringify(['host', ...normalizedFilters]))
    expect(getRuntimeScopedSkillDiscoveryKey(remote('env-a'), target)).toBe(
      JSON.stringify(['runtime:env-a', ...normalizedFilters])
    )
    expect(getSkillDiscoveryTargetKey(target, [], [])).toBe(
      JSON.stringify(['host', ...normalizedFilters])
    )
    expect(getSkillDiscoveryTargetKey(target, ['ORCHESTRATION'], [])).toBe(
      JSON.stringify(['host', ['orchestration'], ['home']])
    )
  })

  it('keys the bounded cache by runtime scope, not by the client target', async () => {
    // Why: #6887 scopes remote scans by environment. The cap rewrites this same
    // module, so pin that getRuntimeScopedSkillDiscoveryKey stays the producer —
    // keying off getSkillDiscoveryTargetKey would bound remotes under 'host'.
    expect(getRuntimeScopedSkillDiscoveryKey(remote('env-a'), undefined)).toBe('runtime:env-a')
    expect(getRuntimeScopedSkillDiscoveryKey(remote('env-a'), { runtime: 'host' })).toBe(
      'runtime:env-a'
    )
    expect(getRuntimeScopedSkillDiscoveryKey(LOCAL, { runtime: 'host' })).toBe('host')

    const discover = discoverSkillsForRuntimeTarget
    discover.mockResolvedValueOnce(result(1))
    discover.mockResolvedValueOnce(result(2))
    discover.mockResolvedValueOnce(result(3))

    // Two environments must not share an entry, and neither may serve the local key.
    await expect(discoverInstalledAgentSkills(false, undefined, remote('env-a'))).resolves.toEqual(
      result(1)
    )
    await expect(discoverInstalledAgentSkills(false, undefined, remote('env-b'))).resolves.toEqual(
      result(2)
    )
    await expect(discoverInstalledAgentSkills(false, undefined, LOCAL)).resolves.toEqual(result(3))
    expect(discover).toHaveBeenCalledTimes(3)

    // ...and each is independently cached under its own runtime-scoped key.
    await expect(discoverInstalledAgentSkills(false, undefined, remote('env-a'))).resolves.toEqual(
      result(1)
    )
    await expect(discoverInstalledAgentSkills(false, undefined, remote('env-b'))).resolves.toEqual(
      result(2)
    )
    await expect(discoverInstalledAgentSkills(false, undefined, LOCAL)).resolves.toEqual(result(3))
    expect(discover).toHaveBeenCalledTimes(3)
  })

  it('collapses one remote environment onto a single entry across client target shapes', async () => {
    // Why: the client target is dropped for a remote scan, so it must not
    // fragment the key either — otherwise one remote rescans per target shape.
    const discover = discoverSkillsForRuntimeTarget
    discover.mockResolvedValue(result(1))

    await discoverInstalledAgentSkills(false, { runtime: 'host' }, remote('env-a'))
    await discoverInstalledAgentSkills(
      false,
      { projectRuntime: resolvedLocalProjectRuntime },
      remote('env-a')
    )
    await discoverInstalledAgentSkills(false, undefined, remote('env-a'))

    expect(discover).toHaveBeenCalledTimes(1)
  })
})
