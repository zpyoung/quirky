import { describe, expect, it } from 'vitest'
import {
  createMobileWebShellSession,
  activated,
  gatesChanged,
  readyAgain,
  shellFailed,
  CACHED,
  MANIFEST,
  OPEN_CACHED,
  ROUTE,
  afterCacheRead,
  readySession,
  run,
  started,
  BUNDLE_REFUSED,
  LINK_LOST,
  withoutRecord
} from './mobile-web-shell-session-test-fixtures'
import { shellPageFrame } from './shell-page-frame'

const CHECKING = { kind: 'checking' }
const NO_BUNDLE_WALL = { kind: 'wall', verdict: { kind: 'blocked', reason: 'bundle-unavailable' } }
const STATUS_UNREADABLE = { statusReadable: false, hostCapabilities: [] }
const OPEN_CACHE = [{ kind: 'open-cache' }]
const DELETE_AND_REOPEN = [{ kind: 'delete-cache' }, { kind: 'open-cache' }]
const DOWNLOAD_FAILED = { kind: 'failed', reason: 'download-failed', retriedOnce: false }
const SUSPECT_BYTES = ['generation-unreadable', 'document-load-failed'] as const

/** A ready session and whatever happened to it next. */
const afterReady = (...events: Parameters<typeof run>[1][]) =>
  run(readySession().session, ...events)

describe('the gates decide whether a step is taken at all', () => {
  it.each([
    ['waits while a connection is still being made', { reachability: 'connecting' }, CHECKING, []],
    [
      'waits while status.get is still pending rather than reading its empty capabilities',
      { statusPending: true, hostCapabilities: [] },
      CHECKING,
      []
    ],
    [
      'says a status could not be read rather than walling or waiting on it forever',
      STATUS_UNREADABLE,
      { kind: 'failed', reason: 'status-unreadable', retriedOnce: false },
      []
    ],
    [
      'walls a readable host that serves no bundle rather than falling back to a native screen',
      { hostCapabilities: [] },
      NO_BUNDLE_WALL,
      []
    ],
    ['sweeps and reads the cache once the capability is answered', {}, CHECKING, OPEN_CACHE],
    [
      'reads the cache for an unreachable host too, before deciding anything',
      { reachability: 'unreachable' },
      CHECKING,
      OPEN_CACHE
    ]
  ] as const)('%s', (_name, overrides, state, effects) => {
    const step = started(overrides)
    expect(step.session.state).toEqual(state)
    expect(step.effects).toEqual(effects)
  })

  it('picks the flow back up if that status ever becomes readable', () => {
    const step = run(started(STATUS_UNREADABLE).session, gatesChanged())
    expect(step.session.state).toEqual(CHECKING)
    expect(step.effects).toEqual(OPEN_CACHE)
  })
})

describe('the offline rule', () => {
  const offlineRead = (generation: typeof CACHED | null) =>
    run(started({ reachability: 'unreachable' }).session, { type: 'cache-read', generation })

  it.each([
    [
      "shows offline, not a wall, when an unreachable host's cached bundle lists no such route",
      { ...CACHED, routes: [] }
    ],
    ['says so when an unreachable host has nothing cached', null]
  ])('%s', (_name, generation) => {
    const step = offlineRead(generation)
    expect(step.session.state).toEqual({ kind: 'offline' })
    expect(step.effects).toEqual([])
  })

  it('opens a cached generation with no compat check when the host is unreachable', () => {
    const start = started({ reachability: 'unreachable', hostCapabilities: [] })
    const step = run(start.session, { type: 'cache-read', generation: CACHED })
    expect(step.session.state).toEqual({ kind: 'activating', source: 'cache' })
    expect(step.effects).toEqual([OPEN_CACHED])
  })

  it('waits on a cache read that lands mid-dial instead of opening it unchecked', () => {
    const dialling = run(started().session, gatesChanged({ reachability: 'connecting' }))
    const step = run(dialling.session, { type: 'cache-read', generation: CACHED })
    expect(step.session.state).toEqual(CHECKING)
    expect(step.session.cached).toEqual(CACHED)
    expect(step.effects).toEqual([])
  })

  it('restarts the flow when the host becomes reachable while offline is showing', () => {
    expect(run(offlineRead(null).session, gatesChanged()).effects).toEqual(OPEN_CACHE)
  })
})

describe('the connected flow', () => {
  const read = (manifest: Partial<typeof MANIFEST> = {}, cached: typeof CACHED | null = null) =>
    run(afterCacheRead(cached).session, {
      type: 'manifest-read',
      manifest: { ...MANIFEST, ...manifest }
    })

  it('asks the host for a manifest once the cache has been read', () => {
    expect(afterCacheRead(null).effects).toEqual([{ kind: 'read-manifest' }])
    expect(afterCacheRead(CACHED).effects).toEqual([{ kind: 'read-manifest' }])
  })

  it('walls a manifest written in a schema this shell does not know', () => {
    const step = read({ schemaVersion: 99 })
    expect(step.session.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'bundle-shell-too-old', schemaVersion: 99 }
    })
    expect(step.effects).toEqual([])
  })

  it('opens a same-build hit without paging, under the fresh grants', () => {
    // Stored routes this shell cannot serve: only the fresh manifest's grants make it a page.
    const stale = { ...CACHED, routes: [{ pathname: '/h/[hostId]', grants: ['teleport'] }] }
    const step = read({}, stale)
    expect(step.session.state).toEqual({ kind: 'activating', source: 'cache' })
    // Only the open: a write beside the generation would race the native view reading it.
    expect(step.effects).toEqual([OPEN_CACHED])
    expect(step.session.routeGrants).toEqual(['navigate'])
  })

  it('downloads when the cached build id is a different one', () => {
    const step = read({}, { ...CACHED, buildId: 'c'.repeat(64) })
    expect(step.session.state).toEqual({
      kind: 'fetching',
      completedAssets: 0,
      totalAssets: 4,
      receivedBytes: 0,
      totalBytes: 4096
    })
    expect(step.effects).toEqual([{ kind: 'download' }])
  })

  it('downloads when there is no cache at all', () => {
    expect(read().effects).toEqual([{ kind: 'download' }])
  })

  it('still walls a listed route whose bundle this shell cannot read', () => {
    expect(read({ schemaVersion: 99 }).session.state).toMatchObject({
      kind: 'wall',
      verdict: { reason: 'bundle-shell-too-old' }
    })
  })

  it.each([0, undefined])(
    'walls a listed route whose page is older than this shell, as a desktop to update (%s)',
    (pageVersion) => {
      expect(read({ pageVersion }).session.state).toEqual({
        kind: 'wall',
        verdict: {
          kind: 'blocked',
          reason: 'bundle-incompatible',
          side: 'desktop',
          pageVersion: 0,
          requiredPageVersion: 1
        }
      })
    }
  )

  it('tells the page which routes it may keep, so it hands the rest back', () => {
    expect(read().session.pageRoutes).toEqual(['/h/[hostId]'])
  })

  it('carries download progress and then stages and activates', () => {
    const progressed = run(read().session, {
      type: 'fetch-progress',
      completedAssets: 2,
      totalAssets: 4,
      receivedBytes: 2048,
      totalBytes: 4096
    })
    expect(progressed.session.state).toMatchObject({ kind: 'fetching', completedAssets: 2 })
    const staged = run(progressed.session, { type: 'download-staged' })
    expect(staged.session.state).toEqual({ kind: 'activating', source: 'download' })
    const ready = run(
      staged.session,
      activated({ generationDirectory: '/cache/gen', elapsedMs: 900 })
    )
    expect(ready.session.state).toEqual({
      kind: 'ready',
      generationDirectory: '/cache/gen',
      sessionId: 'session-one',
      buildId: MANIFEST.buildId,
      totalBytes: 4096,
      elapsedMs: 900
    })
  })

  it('ignores progress that arrives after the fetching state is gone', () => {
    const ready = readySession()
    const step = run(ready.session, {
      type: 'fetch-progress',
      completedAssets: 1,
      totalAssets: 4,
      receivedBytes: 1,
      totalBytes: 4096
    })
    expect(step.session.state).toEqual(ready.session.state)
  })

  it('fails when the download or the cache write never produced a generation', () => {
    const step = run(afterCacheRead(null).session, {
      type: 'download-failed',
      cause: BUNDLE_REFUSED
    })
    expect(step.session.state).toEqual(DOWNLOAD_FAILED)
  })
})

describe('a read the link cut short falls back to what is on disk', () => {
  const linkLost = (cached: typeof CACHED | null) =>
    run(afterCacheRead(cached).session, { type: 'download-failed', cause: LINK_LOST })

  it('opens the cached generation when the socket drops before the reachability change does', () => {
    const step = linkLost(CACHED)
    expect(step.session.state).toEqual({ kind: 'activating', source: 'cache' })
    expect(withoutRecord(step.effects)).toEqual([OPEN_CACHED])
    const ready = run(step.session, activated({ buildId: CACHED.buildId }))
    expect(ready.session.state).toMatchObject({ kind: 'ready', buildId: CACHED.buildId })
  })

  it('still says the workspace could not be downloaded when nothing is on disk', () => {
    const step = linkLost(null)
    expect(step.session.state).toEqual(DOWNLOAD_FAILED)
    expect(withoutRecord(step.effects)).toEqual([])
  })

  it('leaves no notice on it, because nothing says an update was there to fail', () => {
    expect(linkLost(CACHED).session.updateNotice).toBeNull()
  })
})

describe('a displayed generation is not restarted by the gates', () => {
  it.each(['connected', 'unreachable', 'connecting'] as const)(
    'keeps a ready session when reachability becomes %s',
    (reachability) => {
      const ready = readySession()
      const step = run(ready.session, gatesChanged({ reachability }))
      expect(step.session.state).toEqual(ready.session.state)
      expect(step.effects).toEqual([])
    }
  )

  it('keeps a wall and a terminal failure', () => {
    const wall = started({ hostCapabilities: [] })
    expect(run(wall.session, gatesChanged()).effects).toEqual([])
    const failed = run(afterCacheRead(null).session, {
      type: 'download-failed',
      cause: BUNDLE_REFUSED
    })
    expect(run(failed.session, gatesChanged()).effects).toEqual([])
  })
})

describe('recovery follows the shell view contract', () => {
  it.each(SUSPECT_BYTES)('deletes this host cache and runs once more on %s', (reason) => {
    const step = afterReady(shellFailed(reason))
    expect(step.effects).toEqual(DELETE_AND_REOPEN)
    expect(step.session.state).toEqual(CHECKING)
    expect(step.session.retriedOnce).toBe(true)
    expect(step.session.cached).toBeNull()
  })

  it('takes a recovery through the gate rather than back to a manifest check', () => {
    // A ready session stores a failed status probe without acting on it.
    const stale = afterReady(gatesChanged(STATUS_UNREADABLE))
    expect(stale.session.state).toMatchObject({ kind: 'ready' })
    const step = run(stale.session, shellFailed('document-load-failed'))
    expect(step.session.state).toEqual({
      kind: 'failed',
      reason: 'status-unreadable',
      retriedOnce: true
    })
    expect(step.effects).toEqual([{ kind: 'delete-cache' }])
    const rearmed = run(step.session, gatesChanged())
    expect(rearmed.session.state).toEqual(CHECKING)
    expect(rearmed.effects).toEqual(OPEN_CACHE)
  })

  it('walls a recovery when the host no longer serves a bundle', () => {
    const step = afterReady(
      gatesChanged({ hostCapabilities: [] }),
      shellFailed('document-load-failed')
    )
    expect(step.session.state).toEqual(NO_BUNDLE_WALL)
    // The bytes that failed are suspect whatever screen follows them.
    expect(step.effects).toEqual([{ kind: 'delete-cache' }])
  })

  it('deletes the suspect cache and waits when the recovery lands mid-reconnect', () => {
    const step = afterReady(
      gatesChanged({ reachability: 'connecting' }),
      shellFailed('generation-unreadable')
    )
    expect(step.session.state).toEqual(CHECKING)
    expect(step.effects).toEqual([{ kind: 'delete-cache' }])
    expect(run(step.session, gatesChanged()).effects).toEqual(OPEN_CACHE)
  })

  it.each(SUSPECT_BYTES)('is terminal the second time %s is reported', (reason) => {
    const refetched = readyAgain(afterReady(shellFailed(reason)).session, 'session-two')
    const second = run(refetched.session, shellFailed(reason))
    expect(second.effects).toEqual([])
    expect(second.session.state).toEqual({ kind: 'failed', reason, retriedOnce: true })
  })

  it('remounts once on render-process-gone and never deletes anything', () => {
    const ready = readySession()
    const step = run(ready.session, shellFailed('render-process-gone'))
    expect(step.effects).toEqual([{ kind: 'remount' }])
    expect(step.session.state).toEqual(ready.session.state)
    const remounted = run(step.session, { type: 'remounted', sessionId: 'session-two' })
    expect(remounted.session.state).toMatchObject({
      kind: 'ready',
      sessionId: 'session-two',
      generationDirectory: CACHED.directory
    })
  })

  it('is terminal the second time the render process is gone, still without a delete', () => {
    const second = afterReady(
      shellFailed('render-process-gone'),
      { type: 'remounted', sessionId: 'session-two' },
      shellFailed('render-process-gone')
    )
    expect(second.effects).toEqual([])
    expect(second.session.state).toEqual({
      kind: 'failed',
      reason: 'render-process-gone',
      retriedOnce: false
    })
  })

  it('is terminal on the first isolation-unavailable, with no retry and no delete', () => {
    const step = afterReady(shellFailed('isolation-unavailable'))
    expect(step.effects).toEqual([])
    expect(step.session.state).toEqual({
      kind: 'failed',
      reason: 'isolation-unavailable',
      retriedOnce: false
    })
  })

  it('ignores a session id for a generation that is no longer ready', () => {
    const step = run(started().session, { type: 'remounted', sessionId: 'session-two' })
    expect(step.session.state).toEqual(CHECKING)
  })
})

describe('try again', () => {
  it('reopens the verified build without deleting or downloading it again', () => {
    const first = afterReady(shellFailed('document-load-failed'))
    const refetched = readyAgain(first.session, 'session-two')
    const failed = run(refetched.session, shellFailed('document-load-failed'))
    const retried = run(failed.session, { type: 'retry-pressed' })
    expect(retried.session).toMatchObject({
      retriedOnce: false,
      remountedOnce: false,
      cached: null
    })
    expect(retried.effects).toEqual(OPEN_CACHE)
    const manifest = run(retried.session, { type: 'cache-read', generation: CACHED })
    expect(manifest.effects).toEqual([{ kind: 'read-manifest' }])
    const reopened = run(manifest.session, { type: 'manifest-read', manifest: MANIFEST })
    expect(reopened.effects).toEqual([OPEN_CACHED])
    const again = run(
      reopened.session,
      activated({ sessionId: 'session-three', elapsedMs: 3 }),
      shellFailed('document-load-failed')
    )
    expect(again.effects).toEqual([])
    expect(again.session.state).toMatchObject({ kind: 'failed', reason: 'document-load-failed' })
  })

  it('stays walled rather than looping when the host still serves no bundle', () => {
    const retried = run(started({ hostCapabilities: [] }).session, { type: 'retry-pressed' })
    expect(retried.session.state).toEqual(NO_BUNDLE_WALL)
    expect(retried.effects).toEqual([])
  })

  it('does nothing but reset when no gates have arrived yet', () => {
    const step = run(createMobileWebShellSession(ROUTE), { type: 'retry-pressed' })
    expect(step.session.state).toEqual(CHECKING)
    expect(step.effects).toEqual([])
  })
})

describe('a result from a superseded flow reports into nothing', () => {
  it('drops the cache read of a run a reconnect replaced, so nothing opens unchecked', () => {
    const first = started({ reachability: 'unreachable' })
    const restarted = run(first.session, gatesChanged())
    expect(restarted.effects).toEqual(OPEN_CACHE)
    const stale = run(restarted.session, {
      type: 'cache-read',
      flow: first.session.flow,
      generation: CACHED
    })
    expect(stale.effects).toEqual([])
    expect(stale.session.cached).toBeNull()
    expect(run(stale.session, { type: 'cache-read', generation: CACHED }).effects).toEqual([
      { kind: 'read-manifest' }
    ])
  })

  it('drops the manifest of a run the socket drop replaced, so no download is asked for', () => {
    const first = afterCacheRead(null)
    const restarted = run(first.session, gatesChanged({ reachability: 'unreachable' }))
    const stale = run(restarted.session, {
      type: 'manifest-read',
      flow: first.session.flow,
      manifest: MANIFEST
    })
    expect(stale.effects).toEqual([])
    expect(stale.session.state).toEqual(CHECKING)
    const current = run(stale.session, { type: 'cache-read', generation: null })
    expect(current.session.state).toEqual({ kind: 'offline' })
    expect(current.effects).toEqual([])
  })

  it('keeps a workspace on screen when the manifest read the drop abandoned finally rejects', () => {
    const inFlight = afterCacheRead(CACHED)
    const ready = run(
      inFlight.session,
      gatesChanged({ reachability: 'unreachable' }),
      { type: 'cache-read', generation: CACHED },
      activated({ buildId: CACHED.buildId, elapsedMs: 4 })
    )
    expect(ready.session.state).toMatchObject({ kind: 'ready' })
    const late = run(ready.session, {
      type: 'download-failed',
      cause: BUNDLE_REFUSED,
      flow: inFlight.session.flow
    })
    expect(late.session.state).toEqual(ready.session.state)
  })

  it('applies a remount of the current flow and ignores one from a replaced run', () => {
    const ready = readySession()
    const remounting = run(ready.session, shellFailed('render-process-gone'))
    const stale = run(remounting.session, {
      type: 'remounted',
      flow: remounting.session.flow - 1,
      sessionId: 'session-stale'
    })
    expect(stale.session.state).toEqual(ready.session.state)
    expect(
      run(stale.session, { type: 'remounted', sessionId: 'session-two' }).session.state
    ).toMatchObject({ sessionId: 'session-two' })
  })
})

describe('the remount budget is one per session, not one per reconnect', () => {
  it('keeps the latch set when the gates restart the flow after a load failure', () => {
    const remounted = afterReady(
      shellFailed('render-process-gone'),
      { type: 'remounted', sessionId: 'session-two' },
      shellFailed('document-load-failed')
    )
    expect(remounted.session.remountedOnce).toBe(true)
    const restarted = run(remounted.session, gatesChanged())
    expect(restarted.session.remountedOnce).toBe(true)
    expect(run(restarted.session, { type: 'retry-pressed' }).session.remountedOnce).toBe(false)
  })
})

describe('only the state that mounted the view hears the view', () => {
  it('ignores the second failure of one native batch, leaving the first recovery running', () => {
    const recovering = afterReady(shellFailed('document-load-failed'))
    const batched = run(recovering.session, shellFailed('render-process-gone'))
    expect(batched.session.state).toEqual(CHECKING)
    expect(batched.effects).toEqual([])
    expect(batched.session.flow).toBe(recovering.session.flow)
    // The cache read the recovery already asked for still lands on the recovery.
    expect(run(batched.session, { type: 'cache-read', generation: null }).effects).toEqual([
      { kind: 'read-manifest' }
    ])
  })

  it('leaves a wall standing when a view that is no longer mounted reports a failure', () => {
    const wall = started({ hostCapabilities: [] })
    const step = run(wall.session, shellFailed('isolation-unavailable'))
    expect(step.session.state).toEqual(wall.session.state)
    expect(step.effects).toEqual([])
  })
})

describe('a gates change that says nothing new starts nothing', () => {
  it('leaves a check in flight alone rather than sweeping and reading a second time', () => {
    const checking = started()
    const again = run(checking.session, gatesChanged())
    expect(again.effects).toEqual([])
    expect(again.session.flow).toBe(checking.session.flow)
  })

  it('holds the offline screen through a reconnect cycle that never reaches the host', () => {
    const cycled = run(
      started({ reachability: 'unreachable' }).session,
      { type: 'cache-read', generation: null },
      gatesChanged({ reachability: 'unreachable' }),
      gatesChanged({ reachability: 'unreachable' })
    )
    expect(cycled.effects).toEqual([])
    expect(cycled.session.state).toEqual({ kind: 'offline' })
  })

  it('restarts on the verdict that changed, not on the object that was rebuilt', () => {
    const settled = run(started({ statusPending: true }).session, gatesChanged())
    expect(settled.effects).toEqual(OPEN_CACHE)
  })

  it('walls a check in flight when the host stops serving a bundle', () => {
    const step = run(started().session, gatesChanged({ hostCapabilities: [] }))
    expect(step.session.state).toEqual(NO_BUNDLE_WALL)
  })
})

// A finished load only proves a response was painted; the page's first frame proves its code ran.
describe('the page has to speak for the document that loaded', () => {
  it('arms one wait when the document finishes and the page has not spoken', () => {
    const step = afterReady({ type: 'document-loaded' })
    expect(step.effects).toEqual([{ kind: 'await-page-ready' }])
    expect(step.session.state.kind).toBe('ready')
  })

  it('arms nothing when the page spoke first, because there is nothing left to wait for', () => {
    const step = afterReady({ type: 'page-ready' }, { type: 'document-loaded' })
    expect(step.effects).toEqual([])
    expect(step.session.pageReady).toBe(true)
  })

  it('arms nothing outside ready, where no view exists to have loaded anything', () => {
    const step = run(afterCacheRead(null).session, { type: 'document-loaded' })
    expect(step.effects).toEqual([])
  })

  it('deletes the cache and runs the flow again when the wait expires', () => {
    const step = afterReady({ type: 'document-loaded' }, { type: 'page-ready-deadline' })
    expect(step.effects).toEqual(DELETE_AND_REOPEN)
    expect(step.session.retriedOnce).toBe(true)
    expect(step.session.state.kind).toBe('checking')
  })

  it('does nothing when the wait expires after the page has spoken', () => {
    const step = afterReady(
      { type: 'document-loaded' },
      { type: 'page-ready' },
      { type: 'page-ready-deadline' }
    )
    expect(step.effects).toEqual([])
    expect(step.session.state.kind).toBe('ready')
  })

  it('drops the expiry of a wait a restarted flow left behind', () => {
    const ready = afterReady({ type: 'document-loaded' })
    const step = run(
      ready.session,
      { type: 'retry-pressed' },
      { type: 'page-ready-deadline', flow: ready.session.flow }
    )
    expect(step.session.state.kind).toBe('checking')
    expect(step.session.retriedOnce).toBe(false)
  })

  it('makes the second document prove itself, rather than riding the first one word', () => {
    const remounted = afterReady(
      { type: 'page-ready' },
      { type: 'remounted', sessionId: 'session-two' }
    )
    expect(remounted.session.pageReady).toBe(false)
    expect(run(remounted.session, { type: 'document-loaded' }).effects).toEqual([
      { kind: 'await-page-ready' }
    ])
  })

  it('leaves a remounted document its own wait when the first one expires late', () => {
    const first = afterReady({ type: 'document-loaded' }, { type: 'page-ready' })
    const second = run(
      first.session,
      shellFailed('render-process-gone'),
      { type: 'remounted', sessionId: 'session-two' },
      { type: 'document-loaded' }
    )
    // The second document has not spoken, so only the remount's new flow keeps this expiry off it.
    const step = run(second.session, { type: 'page-ready-deadline', flow: first.session.flow })
    expect(step.effects).toEqual([])
    expect(step.session.state).toMatchObject({ kind: 'ready', sessionId: 'session-two' })
  })

  it('makes a freshly activated generation prove itself too', () => {
    const reactivated = afterReady(
      { type: 'page-ready' },
      activated({ sessionId: 'session-three', elapsedMs: 9 })
    )
    expect(reactivated.session.pageReady).toBe(false)
  })
})

// A load the view refuses or never commits reports nothing, so only a clock ends the wait.
describe('the view has to finish the document it was given', () => {
  it('arms the wait when a generation is put on screen', () => {
    expect(readySession().effects).toContainEqual({ kind: 'await-document-load' })
  })

  it('arms it again for a new document and for a remount', () => {
    const armed = [{ kind: 'await-document-load' }]
    expect(afterReady({ type: 'document-started' }).effects).toEqual(armed)
    expect(afterReady({ type: 'remounted', sessionId: 'session-two' }).effects).toEqual(armed)
  })

  it('deletes the cache and runs the flow again when no document ever finished', () => {
    const step = afterReady({ type: 'document-started' }, { type: 'document-load-deadline' })
    expect(step.effects).toEqual(DELETE_AND_REOPEN)
    expect(step.session.state.kind).toBe('checking')
  })

  it('does nothing once the document finished or the page spoke', () => {
    expect(
      afterReady({ type: 'document-loaded' }, { type: 'document-load-deadline' }).effects
    ).toEqual([])
    const spoke = afterReady({ type: 'page-ready' }, { type: 'document-load-deadline' })
    expect(spoke.session.state.kind).toBe('ready')
  })

  it('drops the wait a replaced document left behind', () => {
    const ready = readySession()
    const step = run(
      ready.session,
      { type: 'document-started' },
      { type: 'document-load-deadline', flow: ready.session.flow }
    )
    expect(step.effects).toEqual([])
    expect(step.session.state.kind).toBe('ready')
  })

  it('makes the next document finish on its own', () => {
    const next = afterReady({ type: 'document-loaded' }, { type: 'document-started' })
    expect(next.session.documentLoaded).toBe(false)
  })
})

// `ready` is posted before the page has built anything, so only the paint report uncovers the view.
describe('the page reporting a frame on screen', () => {
  const paintedSession = () => afterReady({ type: 'page-ready' }, { type: 'page-painted' })

  it('keeps the frame covered past ready until the report', () => {
    const spoken = afterReady({ type: 'page-ready' })
    expect(spoken.session.pagePainted).toBe(false)
    expect(shellPageFrame(spoken.session)).toBe('unpainted')
    const painted = run(spoken.session, { type: 'page-painted' })
    expect(painted.session.pagePainted).toBe(true)
    expect(shellPageFrame(painted.session)).toBe('painted')
  })

  it('makes a remounted document report its own frame', () => {
    const remounted = run(paintedSession().session, {
      type: 'remounted',
      sessionId: 'session-two'
    })
    expect(remounted.session.pagePainted).toBe(false)
    expect(shellPageFrame(remounted.session)).toBe('unpainted')
  })

  it('makes a freshly activated generation report its own frame', () => {
    const reactivated = run(
      paintedSession().session,
      activated({ sessionId: 'session-three', elapsedMs: 9 })
    )
    expect(reactivated.session.pagePainted).toBe(false)
  })

  it('makes the document that replaced a painted one inside this mount report its own frame', () => {
    const painted = paintedSession()
    expect(shellPageFrame(painted.session)).toBe('painted')
    // No new session and no new generation: the view reloaded under the one already on screen.
    const restarted = run(painted.session, { type: 'document-started' })
    expect(restarted.session.pagePainted).toBe(false)
    const reasked = run(restarted.session, { type: 'page-ready' })
    expect(shellPageFrame(reasked.session)).toBe('unpainted')
    expect(shellPageFrame(run(reasked.session, { type: 'page-painted' }).session)).toBe('painted')
  })

  it('retires the wait the document it replaced armed', () => {
    const loaded = afterReady({ type: 'document-loaded' })
    expect(loaded.effects).toEqual([{ kind: 'await-page-ready' }])
    const restarted = run(loaded.session, { type: 'page-ready' }, { type: 'document-started' })
    const expired = run(restarted.session, {
      type: 'page-ready-deadline',
      flow: loaded.session.flow
    })
    expect(expired.session.state.kind).toBe('ready')
    // The replacement arms its own wait, so a document that never speaks still ends the session.
    const reloaded = run(restarted.session, { type: 'document-loaded' })
    expect(reloaded.effects).toEqual([{ kind: 'await-page-ready' }])
  })

  it('keeps the frame of a document that repeats its own handshake', () => {
    const painted = run(paintedSession().session, { type: 'page-ready' })
    expect(painted.session.pagePainted).toBe(true)
    expect(shellPageFrame(painted.session)).toBe('painted')
  })

  it('records nothing from a page whose generation is no longer on screen', () => {
    const failed = afterReady(shellFailed('document-load-failed'))
    expect(failed.session.state.kind).not.toBe('ready')
    expect(run(failed.session, { type: 'page-painted' }).session.pagePainted).toBe(false)
  })
})
