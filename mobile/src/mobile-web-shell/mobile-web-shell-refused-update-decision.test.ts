import { describe, expect, it } from 'vitest'
import {
  CACHED,
  CACHED_BELOW_HOST_FLOOR,
  MANIFEST,
  MANIFEST_WIRE,
  OPEN_CACHED,
  PAGE_ROUTES,
  activated,
  afterCacheRead,
  gatesChanged,
  manifestFacts,
  run,
  shellFailed,
  BUNDLE_REFUSED,
  LINK_LOST,
  withoutRecord
} from './mobile-web-shell-session-test-fixtures'
import type { MobileWebShellManifestFacts } from './mobile-web-shell-session-contract'

const DOWNLOAD_FAILED = { kind: 'failed', reason: 'download-failed', retriedOnce: false }
const BELOW_FLOOR_WALL = {
  kind: 'wall',
  verdict: {
    kind: 'blocked',
    reason: 'bundle-incompatible',
    side: 'mobile',
    bundleRuntimeProtocolVersion: 0,
    requiredBundleRuntimeProtocolVersion: 1
  }
}
/** Different bytes, so a different id, and a grant edit only the bundle carrying it may use. */
const NEWER = manifestFacts({
  ...MANIFEST_WIRE,
  buildId: 'c'.repeat(64),
  routes: [{ pathname: '/h/[hostId]', grants: ['navigate', 'storage'] }]
})

/** Connected, a generation on disk (or not), a newer one read and asked for. */
function fetching(cached: Parameters<typeof afterCacheRead>[0] = CACHED) {
  return run(afterCacheRead(cached).session, { type: 'manifest-read', manifest: NEWER })
}

function refused(cached: Parameters<typeof afterCacheRead>[0] = CACHED) {
  return run(fetching(cached).session, { type: 'download-failed', cause: BUNDLE_REFUSED })
}

/** The newer generation's fetch refused and the cached one on screen. */
function servedAfterRefusal() {
  return run(refused().session, activated({ buildId: CACHED.buildId, elapsedMs: 8 }))
}

describe('an update this shell refused falls back to the generation that already works', () => {
  it('asks for the newer generation before any of this, so the refusal is a real one', () => {
    expect(fetching().session.state).toMatchObject({ kind: 'fetching' })
    expect(fetching().effects).toEqual([{ kind: 'download' }])
  })

  it('opens the cached generation rather than walling a host it can still reach', () => {
    const step = refused()
    expect(step.session.state).toEqual({ kind: 'activating', source: 'cache' })
    expect(withoutRecord(step.effects)).toEqual([OPEN_CACHED])
    expect(step.session.updateNotice).toBe('update-failed')
  })

  it('runs it under its own grants, not the ones the refused manifest declared', () => {
    expect(refused().session.routeGrants).toEqual(['navigate'])
  })

  it('names the refusal as a notice beside the workspace, not as a state in front of it', () => {
    const ready = servedAfterRefusal()
    expect(ready.session.state).toMatchObject({ kind: 'ready', buildId: CACHED.buildId })
    expect(ready.session.updateNotice).toBe('update-failed')
  })

  it('leaves the refused generation out of the cache and keeps the cached one', () => {
    const step = refused()
    expect(step.session.cached).toEqual(CACHED)
    expect(step.effects.map((effect) => effect.kind)).not.toContain('delete-cache')
  })

  it('still walls when there is no cached generation to fall back to', () => {
    const failed = refused(null)
    expect(failed.session.state).toEqual(DOWNLOAD_FAILED)
    expect(withoutRecord(failed.effects)).toEqual([])
  })

  it('walls the cached generation the host has moved past rather than serving it', () => {
    const step = refused(CACHED_BELOW_HOST_FLOOR)
    expect(step.session.state).toEqual(BELOW_FLOOR_WALL)
    expect(withoutRecord(step.effects)).toEqual([])
  })

  // The newer manifest claimed the route, so a cache lacking it is this download's failure.
  it.each([
    [
      'shows the download failure when the cached bundle never carried the route, before any wall',
      []
    ],
    [
      // Every generation cached from a desktop older than the field.
      'shows the download failure for a generation from before routes were listed at all',
      undefined
    ]
  ])('%s', (_name, routes) => {
    const step = refused({ ...CACHED_BELOW_HOST_FLOOR, routes })
    expect(step.session.state).toEqual(DOWNLOAD_FAILED)
    expect(step.session.updateNotice).toBeNull()
    expect(withoutRecord(step.effects)).toEqual([])
  })
})

// A `fetching` session stores gate changes without restarting, so the refusal reads them fresh.
describe('the fallback answers each gate verdict the way the rest of the shell does', () => {
  function refusedUnder(patch: Parameters<typeof gatesChanged>[0], cached = CACHED) {
    const moved = run(fetching(cached).session, gatesChanged(patch))
    return run(moved.session, { type: 'download-failed', cause: BUNDLE_REFUSED })
  }

  it('walls the host when it has stopped serving a bundle at all', () => {
    const step = refusedUnder({ hostCapabilities: [] })
    expect(step.session.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'bundle-unavailable' }
    })
    expect(step.session.updateNotice).toBeNull()
    expect(withoutRecord(step.effects)).toEqual([])
  })

  it('says the status could not be read rather than serving a generation it cannot judge', () => {
    const step = refusedUnder({ statusReadable: false, hostCapabilities: [] })
    expect(step.session.state).toEqual({
      kind: 'failed',
      reason: 'status-unreadable',
      retriedOnce: false
    })
    expect(run(step.session, gatesChanged()).effects).toEqual([{ kind: 'open-cache' }])
  })

  it('serves a generation the host can no longer be asked about, compat check and all skipped', () => {
    const step = refusedUnder({ reachability: 'unreachable' }, CACHED_BELOW_HOST_FLOOR)
    expect(step.session.state).toEqual({ kind: 'activating', source: 'cache' })
    expect(step.session.updateNotice).toBe('update-failed')
  })

  it('waits on a dial in progress rather than deciding', () => {
    const step = refusedUnder({ reachability: 'connecting' })
    expect(step.session.state).toEqual({ kind: 'checking' })
    expect(withoutRecord(step.effects)).toEqual([])
    expect(run(step.session, gatesChanged()).effects).toEqual([{ kind: 'open-cache' }])
  })

  it('waits on a status still pending rather than reading its empty capability list', () => {
    const step = refusedUnder({ statusPending: true, hostCapabilities: [] })
    expect(step.session.state).toEqual({ kind: 'checking' })
    expect(withoutRecord(step.effects)).toEqual([])
  })

  it('judges the generation only on the verdict that leaves a host to judge against', () => {
    const step = refusedUnder({}, CACHED_BELOW_HOST_FLOOR)
    expect(step.session.state).toMatchObject({ kind: 'wall' })
  })
})

describe('an update this shell refused, once it is on screen', () => {
  it('tries the update again on the next run of the flow, and drops the notice with it', () => {
    const retried = run(refused().session, { type: 'retry-pressed' })
    expect(retried.session.updateNotice).toBeNull()
    expect(retried.effects).toEqual([{ kind: 'open-cache' }])
    const again = run(retried.session, { type: 'cache-read', generation: CACHED })
    expect(again.effects).toEqual([{ kind: 'read-manifest' }])
    expect(run(again.session, { type: 'manifest-read', manifest: NEWER }).effects).toEqual([
      { kind: 'download' }
    ])
  })

  it('drops the notice the moment the flow runs again, before anything is known again', () => {
    const dropped = run(servedAfterRefusal().session, shellFailed('document-load-failed'))
    expect(dropped.session.updateNotice).toBeNull()
  })
})

// The newer manifest is read before the download, so its grants must not leak onto the old page.
describe('falling back to the cached generation after a failed download', () => {
  const withClipboard = manifestFacts({
    ...MANIFEST_WIRE,
    buildId: 'd'.repeat(64),
    routes: [{ pathname: '/h/[hostId]', grants: ['navigate', 'native.clipboard.read'] }]
  })
  const read = (cached: Parameters<typeof afterCacheRead>[0], manifest = withClipboard) =>
    run(afterCacheRead(cached).session, { type: 'manifest-read', manifest })

  it('opens it under its own grants, not the ones the newer manifest declared', () => {
    const step = run(read(CACHED).session, { type: 'download-failed', cause: LINK_LOST })
    expect(step.session.state.kind).toBe('activating')
    expect([...step.session.routeGrants]).toEqual(['navigate'])
  })

  it('carries a verb declared in the manifest through to the session grants', () => {
    const step = read(
      null,
      manifestFacts({
        ...MANIFEST_WIRE,
        routes: [{ pathname: '/h/[hostId]', grants: ['navigate', 'native.clipboard.write'] }]
      })
    )
    expect([...step.session.routeGrants]).toEqual(['navigate', 'native.clipboard.write'])
  })

  it('had the newer grants before the download failed, so the case discriminates', () => {
    expect([...read(CACHED).session.routeGrants]).toEqual(['navigate', 'native.clipboard.read'])
  })
})

// The page reads `pageRouteGrants` to decide an in-page hop, so a download must carry them too.
describe('the route grants a downloaded generation is activated under', () => {
  const TWO_ROUTES = [
    { pathname: '/h/[hostId]', grants: ['navigate', 'storage'] },
    { pathname: '/h/[hostId]/tasks', grants: ['navigate', 'native.clipboard.write'] }
  ]
  const DOWNLOADED = manifestFacts({
    ...MANIFEST_WIRE,
    buildId: 'c'.repeat(64),
    routes: TWO_ROUTES
  })

  function activate(session: Parameters<typeof run>[0], manifest: MobileWebShellManifestFacts) {
    return run(
      session,
      { type: 'manifest-read', manifest },
      { type: 'download-staged' },
      activated({
        generationDirectory: '/cache/gen',
        sessionId: 'session-downloaded',
        buildId: manifest.buildId,
        elapsedMs: 9
      })
    )
  }

  const matched = () =>
    run(afterCacheRead(CACHED).session, { type: 'manifest-read', manifest: MANIFEST })

  it('is the manifest it downloaded, on a cold cache', () => {
    const step = activate(afterCacheRead(null).session, DOWNLOADED)
    expect(step.session.state.kind).toBe('ready')
    expect(step.session.pageRouteGrants).toEqual(TWO_ROUTES)
  })

  it('is the manifest it matched, on a cached hit', () => {
    expect(matched().session.state.kind).toBe('activating')
    expect(matched().session.pageRouteGrants).toEqual(PAGE_ROUTES)
  })

  it("replaces the previous generation's entries when the generation changes", () => {
    const first = matched()
    expect(first.session.pageRouteGrants).toEqual(PAGE_ROUTES)
    const reread = run(
      first.session,
      { type: 'retry-pressed' },
      { type: 'cache-read', generation: CACHED }
    )
    expect(activate(reread.session, DOWNLOADED).session.pageRouteGrants).toEqual(TWO_ROUTES)
  })
})
