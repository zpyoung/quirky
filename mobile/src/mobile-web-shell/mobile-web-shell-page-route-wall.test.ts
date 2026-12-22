import { describe, expect, it } from 'vitest'
import {
  MANIFEST,
  afterCacheRead,
  createMobileWebShellSession,
  gates,
  run
} from './mobile-web-shell-session-test-fixtures'

const UNLISTED_WALL = { kind: 'wall', verdict: { kind: 'blocked', reason: 'page-route-unlisted' } }

const read = (overrides: Partial<typeof MANIFEST>) =>
  run(afterCacheRead(null).session, {
    type: 'manifest-read',
    manifest: { ...MANIFEST, ...overrides }
  })

/** A route the desktop lists and this app has no screen for, read through to its manifest. */
const unnamedRoute = () =>
  run(
    createMobileWebShellSession('/h/host-1/insights', false, false),
    { type: 'gates-changed', gates: gates() },
    { type: 'cache-read', generation: null },
    { type: 'manifest-read', manifest: MANIFEST }
  )

describe('a manifest whose page does not serve this route walls instead of going native', () => {
  it.each([
    [
      'walls the desktop as too old for a route the bundle does not list',
      [{ pathname: '/h/[hostId]/tasks', grants: [] }],
      UNLISTED_WALL
    ],
    [
      'walls this app as too old for a route listed with a grant it does not implement',
      [{ pathname: '/h/[hostId]', grants: ['navigate', 'teleport'] }],
      { kind: 'wall', verdict: { kind: 'blocked', reason: 'page-route-grant-missing' } }
    ]
  ])('%s', (_name, routes, state) => {
    const step = read({ routes })
    expect(step.session.state).toEqual(state)
    expect(step.effects).toEqual([])
  })

  it('walls the desktop as too old when it predates the routes field itself', () => {
    expect(read({ routes: undefined }).session.state).toEqual(UNLISTED_WALL)
  })

  it('answers the compat wall before the route, since an unreadable schema hides the route list', () => {
    expect(read({ schemaVersion: 99, routes: [] }).session.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'bundle-shell-too-old', schemaVersion: 99 }
    })
  })

  it('walls a page below the floor as it is, whatever routes it lists', () => {
    expect(read({ pageVersion: 0, routes: [] }).session.state).toMatchObject({
      kind: 'wall',
      verdict: { reason: 'bundle-incompatible', side: 'desktop', pageVersion: 0 }
    })
  })

  it('says the screen is unavailable, not the desktop too old, for a pathname this app has no screen for', () => {
    expect(unnamedRoute().session.state).toEqual({ kind: 'route-unavailable' })
  })

  it('says the screen is unavailable when the manifest carries a pattern this shell cannot read', () => {
    const routes = [{ pathname: '/h/[...a]/[...b]', grants: [] }]
    expect(read({ routes }).session.state).toEqual({ kind: 'route-unavailable' })
  })

  it('keeps that answer across a layout flip, which rebuilds the session', () => {
    const flipped = run(unnamedRoute().session, { type: 'layout-changed', wide: true })
    expect(flipped.session.appNamesRoute).toBe(false)
  })
})
