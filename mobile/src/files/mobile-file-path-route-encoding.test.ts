import { describe, expect, it } from 'vitest'
import {
  BRIDGE_ROUTE_HREF_PATTERN,
  BRIDGE_ROUTE_PATHNAME_PATTERN
} from '../mobile-web-shell/bridge/bridge-caps'
import { shellRouteHref } from '../mobile-web-shell/bridge/page-bootstrap'
import { stringifyRouteHref } from '../navigation/route-href'
import { createMobileFilePreviewHref } from './mobile-file-preview-route'
import { shellScreenRoute } from '../mobile-web-shell/shell-screen-route'

// The pathname spells only hostId and worktreeId; the file path is a query param. It needs the
// encoder when it carries whitespace or `#` (the href pattern refuses them) or `&`, `+` or a valid
// `%XX` (URLSearchParams rewrites them).
const ENCODING_LOAD_BEARING = [
  'src/my file.ts',
  'a%2Fb.ts',
  'a#b.ts',
  'a+b.ts',
  'a&b.ts',
  'a\nb.ts'
]
const ENCODING_NEUTRAL = [
  'docs/readme.md',
  '../etc/passwd',
  'docs/日本語.md',
  '/logs/run.txt',
  'a=b.ts',
  'a%b.ts'
]
const HAZARD_PATHS = [...ENCODING_LOAD_BEARING, ...ENCODING_NEUTRAL]

/** The path as the other side reads it back out of the query it arrived in. */
function relativePathFromHref(href: string): string | null {
  const query = href.slice(href.indexOf('?') + 1)
  return new URLSearchParams(query).get('relativePath')
}

describe.each(HAZARD_PATHS)('a file path the route carries: %s', (relativePath) => {
  it('is a route the page can be given, and a pathname with no path in it', () => {
    const route = shellScreenRoute({
      pathname: '/h/host-1/files/preview/wt-1',
      params: { relativePath, source: 'worktree' }
    })
    expect(route).not.toBeNull()
    expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(route?.pathname ?? '')).toBe(true)
  })

  it('survives the href the shell writes into the page history', () => {
    const href = shellRouteHref({
      pathname: '/h/host-1/files/preview/wt-1',
      params: { relativePath, source: 'worktree' }
    })
    expect(BRIDGE_ROUTE_HREF_PATTERN.test(href)).toBe(true)
    expect(relativePathFromHref(href)).toBe(relativePath)
  })

  it('survives the href the page would hand back to the shell', () => {
    const href = stringifyRouteHref(
      createMobileFilePreviewHref({
        hostId: 'host-1',
        worktreeId: 'wt-1',
        relativePath,
        source: 'worktree'
      })
    )
    expect(BRIDGE_ROUTE_HREF_PATTERN.test(href)).toBe(true)
    expect(relativePathFromHref(href)).toBe(relativePath)
  })
})

// Built unencoded, so moving a path between the two lists fails.
describe('what the percent-encoding is load-bearing for', () => {
  const rawHref = (relativePath: string) =>
    `/h/host-1/files/preview/wt-1?relativePath=${relativePath}&source=worktree`

  it.each(ENCODING_NEUTRAL)('survives the query unencoded: %s', (relativePath) => {
    const href = rawHref(relativePath)
    expect(BRIDGE_ROUTE_HREF_PATTERN.test(href)).toBe(true)
    expect(relativePathFromHref(href)).toBe(relativePath)
  })

  it.each(ENCODING_LOAD_BEARING)('does not survive the query unencoded: %s', (relativePath) => {
    const href = rawHref(relativePath)
    const refused = !BRIDGE_ROUTE_HREF_PATTERN.test(href)
    const altered = relativePathFromHref(href) !== relativePath
    expect(refused || altered).toBe(true)
  })
})

describe('what the route vocabulary does refuse', () => {
  it('refuses the same path spelled as a segment, which is why it never is one', () => {
    for (const relativePath of ['../etc/passwd', 'src/my file.ts', 'a#b.ts']) {
      expect(BRIDGE_ROUTE_PATHNAME_PATTERN.test(`/h/host-1/files/preview/${relativePath}`)).toBe(
        false
      )
    }
  })

  it('refuses a fragment even in the query half, so a path carrying one has to be encoded', () => {
    expect(BRIDGE_ROUTE_HREF_PATTERN.test('/h/host-1/files/preview/wt-1?relativePath=a#b.ts')).toBe(
      false
    )
  })
})
