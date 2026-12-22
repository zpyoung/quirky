import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS,
  MobileWebBundleRouteSchema
} from '../../../src/shared/mobile-web-bundle/manifest-contract'
import {
  matchesRoutePattern,
  MOBILE_WEB_SHELL_GRANTS,
  grantsForRoute,
  pageRouteRefusalVerdict,
  routePatternRefusal,
  routeViewOf,
  sameRouteView
} from './page-route-policy'
import { BridgePageRouteGrantsSchema } from './bridge/bridge-page-route-grants'
import { BRIDGE_EXTERNAL_NAVIGATION_GRANT } from './cancelled-navigation-target'
import { BRIDGE_HAPTICS_GRANT } from './bridge/bridge-haptics-notify'
import {
  BRIDGE_NATIVE_METHOD_PREFIX,
  BRIDGE_NATIVE_VERB_NAMES,
  BRIDGE_NATIVE_VERBS
} from './bridge/bridge-native-verbs'
import { BRIDGE_SCREENCAST_BINARY_GRANT } from './bridge/bridge-screencast-grant'

const HOST = '/h/[hostId]'
const TASKS = '/h/[hostId]/tasks'
const SESSION = '/h/[hostId]/session/[worktreeId]'
const OPENED_SESSION = '/h/host-1/session/wt-1'

/** Whether a narrow session on `pathname` would be served the page under `routes`. */
function servesRoute(routes: Parameters<typeof routeViewOf>[0], pathname: string): boolean {
  return routeViewOf(routes, pathname).pageRoutes.some((pattern) =>
    matchesRoutePattern(pathname, pattern)
  )
}

// `pageRoutes` is the filtered list and does not depend on the pathname the session opened.
function pageRoutesOf(routes: Parameters<typeof routeViewOf>[0]): string[] {
  return routeViewOf(routes, '/h/host-1').pageRoutes
}

const route = (pathname: string, ...grants: string[]) => ({ pathname, grants })

const manifestAccepts = (pathname: string, grants: readonly string[]) =>
  MobileWebBundleRouteSchema.safeParse({ pathname, grants }).success

/** The pathnames among `matching` that miss, and among `missing` that match. */
function misreadBy(pattern: string, matching: string[], missing: string[]): string[] {
  return [
    ...matching.filter((pathname) => !matchesRoutePattern(pathname, pattern)),
    ...missing.filter((pathname) => matchesRoutePattern(pathname, pattern))
  ]
}

describe('matching a concrete route against a pattern', () => {
  it.each([
    [
      'matches a dynamic segment against one segment and never against a path',
      HOST,
      ['/h/host-1'],
      ['/h/host-1/session/wt-1', '/h']
    ],
    ['refuses an empty dynamic segment, which is a path with a hole in it', HOST, [], ['/h/']],
    [
      'matches a static segment exactly, case and all',
      TASKS,
      ['/h/host-1/tasks'],
      ['/h/host-1/Tasks', '/h/host-1/accounts']
    ],
    [
      'matches a pattern with several dynamic segments',
      SESSION,
      ['/h/a/session/b'],
      ['/h/a/session']
    ]
  ])('%s', (_name, pattern, matching, missing) => {
    expect(misreadBy(pattern, matching, missing)).toEqual([])
  })
})

// Nothing declares a rest segment yet; a phone already in the store has to read one when it does.
describe('a pattern with a rest segment', () => {
  const PATTERN = '/h/[hostId]/[...page]'
  const FILES_REST = '/h/[hostId]/files/[...page]'

  it.each([
    [
      'matches one segment and as many as follow it',
      PATTERN,
      ['/h/a/x', '/h/a/x/y', '/h/a/x/y/z'],
      []
    ],
    // expo-router's own answer: the tail needs a segment of its own.
    [
      'does not match the prefix it sits on, which is a different screen',
      PATTERN,
      [],
      ['/h/a', '/h/a/']
    ],
    [
      'still holds the segments in front of it to the rule they had',
      PATTERN,
      [],
      ['/g/a/x', '/h//x']
    ],
    ['holds a static segment in front of the tail', FILES_REST, ['/h/a/files/x/y'], ['/h/a/x']],
    [
      'refuses an empty segment in the tail, as the dynamic segments already do',
      PATTERN,
      [],
      ['/h/a/x//y', '/h/a/x/y/']
    ]
  ])('%s', (_name, pattern, matching, missing) => {
    expect(misreadBy(pattern, matching, missing)).toEqual([])
  })

  it.each([
    [
      'refuses a rest segment that is not the last one',
      '/h/[...page]/tail',
      'rest-segment-not-last',
      '/h/a/tail'
    ],
    [
      'refuses a pattern carrying two of them',
      '/h/[...a]/[...b]',
      'rest-segments-repeated',
      '/h/x/y'
    ]
  ])('%s', (_name, pattern, refusal, pathname) => {
    expect(routePatternRefusal(pattern)).toBe(refusal)
    expect(matchesRoutePattern(pathname, pattern)).toBe(false)
  })

  it('reads an ordinary pattern with nothing to refuse', () => {
    for (const pattern of [HOST, SESSION, PATTERN]) {
      expect(routePatternRefusal(pattern), pattern).toBe(null)
    }
  })

  it('is a pathname the manifest contract already accepts, so no field has to change', () => {
    expect(manifestAccepts(PATTERN, ['navigate'])).toBe(true)
  })

  it('serves such a route and grants it what it declared', () => {
    const routes = [route(PATTERN, 'navigate', 'storage')]
    expect(servesRoute(routes, '/h/a/insights/deep/er')).toBe(true)
    expect(grantsForRoute(routes, '/h/a/insights/deep/er')).toEqual(['navigate', 'storage'])
  })

  it("gives an exactly declared route its own grants and not the rest route's", () => {
    const routes = [route(PATTERN, 'navigate', 'storage', 'externalLink'), route(TASKS, 'navigate')]
    expect(grantsForRoute(routes, '/h/a/tasks')).toEqual(['navigate'])
    expect(grantsForRoute(routes, '/h/a/anything/else')).toEqual([
      'navigate',
      'storage',
      'externalLink'
    ])
  })
})

describe('the routes this shell will render from the page', () => {
  it('keeps a route whose grants it implements', () => {
    expect(pageRoutesOf([route(HOST, 'navigate')])).toEqual([HOST])
    expect(pageRoutesOf([route(HOST)])).toEqual([HOST])
  })

  it('drops a route needing a grant this app has never heard of', () => {
    expect(pageRoutesOf([route(HOST, 'navigate', 'teleport'), route(TASKS, 'navigate')])).toEqual([
      TASKS
    ])
  })

  it('answers nothing for a desktop older than the field', () => {
    expect(pageRoutesOf(undefined)).toEqual([])
    expect(servesRoute(undefined, '/h/host-1')).toBe(false)
  })

  it('answers the two halves of the negotiation together', () => {
    const routes = [route(HOST, 'navigate')]
    expect(servesRoute(routes, '/h/host-1')).toBe(true)
    expect(servesRoute(routes, '/h/host-1/tasks')).toBe(false)
    expect(servesRoute([], '/h/host-1')).toBe(false)
  })
})

describe('the grants this app implements', () => {
  it('names exactly what the shell honours over the bridge', () => {
    // The same list `init.grants.native` gives the page.
    expect([...MOBILE_WEB_SHELL_GRANTS]).toEqual([
      'navigate',
      'storage',
      'externalLink',
      'screencastBinary',
      'haptics',
      'externalNavigation',
      'native.clipboard.write',
      'native.clipboard.read',
      'native.link.open',
      'native.media.pick',
      'native.media.read',
      'native.media.release',
      'native.media.name',
      'native.audio.start',
      'native.audio.read',
      'native.audio.stop',
      'native.speech.act',
      'native.storage.read',
      'native.store.row',
      'native.pdf.view',
      'native.file.handoff',
      'native.host.tool'
    ])
  })

  // One grant name the manifest schema refuses makes the phone reject the whole bundle.
  it('names only grants a manifest route may actually carry', () => {
    for (const grant of MOBILE_WEB_SHELL_GRANTS) {
      expect(manifestAccepts(HOST, [grant]), grant).toBe(true)
    }
  })

  it('names exactly three behaviours that are not verbs, each from its own module', () => {
    const tokens = MOBILE_WEB_SHELL_GRANTS.filter(
      (grant) => !grant.startsWith(BRIDGE_NATIVE_METHOD_PREFIX)
    )
    expect([...tokens]).toEqual([
      'navigate',
      'storage',
      'externalLink',
      BRIDGE_SCREENCAST_BINARY_GRANT,
      BRIDGE_HAPTICS_GRANT,
      BRIDGE_EXTERNAL_NAVIGATION_GRANT
    ])
    // Not a verb spelling, and not a notify's dotted name: the grammar would refuse either.
    expect(BRIDGE_EXTERNAL_NAVIGATION_GRANT).toBe('externalNavigation')
    expect(manifestAccepts(HOST, ['native.externalNavigation'])).toBe(false)
  })

  it('names every verb in the table there too, so the two lists cannot drift apart', () => {
    expect(manifestAccepts(HOST, [...BRIDGE_NATIVE_VERB_NAMES])).toBe(true)
  })

  it('serves a route that needs the screencast lane', () => {
    expect(pageRoutesOf([route(SESSION, 'navigate', 'screencastBinary')])).toEqual([SESSION])
  })

  it('drops a grant the route declared and this shell does not implement', () => {
    const routes = [route(SESSION, 'navigate', 'aGrantFromTheFuture')]
    expect(grantsForRoute(routes, OPENED_SESSION)).toEqual(['navigate'])
    expect(pageRoutesOf(routes)).toEqual([])
  })

  it('grants external navigation to a route that declares it optionally', () => {
    const routes = [
      {
        ...route(SESSION, 'navigate', 'storage'),
        optionalGrants: [BRIDGE_EXTERNAL_NAVIGATION_GRANT]
      }
    ]
    expect(grantsForRoute(routes, OPENED_SESSION)).toEqual([
      'navigate',
      'storage',
      BRIDGE_EXTERNAL_NAVIGATION_GRANT
    ])
    // A shell without the behaviour serves the same route, and the page hides the affordance.
    const older = MOBILE_WEB_SHELL_GRANTS.filter(
      (grant) => grant !== BRIDGE_EXTERNAL_NAVIGATION_GRANT
    )
    expect(older).not.toContain(BRIDGE_EXTERNAL_NAVIGATION_GRANT)
    expect(pageRoutesOf(routes)).toEqual([SESSION])
  })

  it('resolves the screencast lane for a route that declares it', () => {
    expect(
      grantsForRoute([route(SESSION, 'navigate', 'screencastBinary')], OPENED_SESSION)
    ).toEqual(['navigate', 'screencastBinary'])
  })
})

describe('the native verbs this app serves', () => {
  it('advertises exactly the verbs the table holds', () => {
    const advertised = MOBILE_WEB_SHELL_GRANTS.filter((grant) =>
      grant.startsWith(BRIDGE_NATIVE_METHOD_PREFIX)
    )
    expect([...advertised].sort()).toEqual([...BRIDGE_NATIVE_VERB_NAMES].sort())
    expect(Object.keys(BRIDGE_NATIVE_VERBS).sort()).toEqual([...BRIDGE_NATIVE_VERB_NAMES].sort())
  })

  it('names them so a route can declare one, which is what keeps that route native without it', () => {
    expect(pageRoutesOf([route(TASKS, 'navigate', 'native.clipboard.write')])).toEqual([TASKS])
    expect(pageRoutesOf([route(TASKS, 'navigate', 'native.dictation.start')])).toEqual([])
  })
})

// The manifest schema does not restrict grant names, so a newer one must not refuse the bundle.
describe('a grant name this build has never heard of', () => {
  it('leaves that route native rather than refusing the bundle', () => {
    expect(
      pageRoutesOf([route(HOST, 'navigate'), route(TASKS, 'navigate', 'native.dictation.start')])
    ).toEqual([HOST])
  })

  it('grants nothing from it either, so a route it names is served none of it', () => {
    expect(
      grantsForRoute([route(HOST, 'navigate', 'native.dictation.start')], '/h/host-1')
    ).toEqual(['navigate'])
  })

  it('carries a verb the build does implement all the way to the session grants', () => {
    expect(
      grantsForRoute([route(TASKS, 'navigate', 'native.clipboard.write')], '/h/host-1/tasks')
    ).toEqual(['navigate', 'native.clipboard.write'])
  })
})

describe('a page route that needs the haptics token', () => {
  const haptic = route(HOST, 'navigate', 'storage', BRIDGE_HAPTICS_GRANT)

  it('is served by this shell, which implements the token', () => {
    expect(pageRoutesOf([haptic])).toEqual([HOST])
  })

  it('renders natively against a shell whose grant list does not carry it', () => {
    // An older shell's view of the declaration: a grant it does not implement, whatever its name.
    expect(pageRoutesOf([route(HOST, 'navigate', 'storage', 'hapticsUnderAnotherName')])).toEqual(
      []
    )
    // The control, so the empty list above is the token and not the other two grants.
    expect(pageRoutesOf([route(HOST, 'navigate', 'storage')])).toEqual([HOST])
  })
})

describe('the pairs a session publishes to the page', () => {
  // `renderer` stands for a field a later desktop writes; the strict pair schema would refuse it.
  const carryingAnUnreadField = [
    {
      ...route(HOST, 'navigate', 'storage'),
      optionalGrants: ['screencastBinary'],
      renderer: 'someLaterDesktopsField'
    }
  ]

  it('publishes only the two members that cross, whatever else the entry carried', () => {
    expect(routeViewOf(carryingAnUnreadField, '/h/host-1').pageRouteGrants).toEqual([
      route(HOST, 'navigate', 'storage', 'screencastBinary')
    ])
  })

  it('publishes pairs the host schema accepts, so the session is not refused with them', () => {
    const { pageRouteGrants } = routeViewOf(carryingAnUnreadField, '/h/host-1')
    const parsed = BridgePageRouteGrantsSchema.safeParse(pageRouteGrants)
    expect(parsed.error?.issues[0]?.message ?? 'accepted').toBe('accepted')
    expect(parsed.success).toBe(true)
  })

  it('copies the list, so nothing the shell keeps is reachable through the frame it hands out', () => {
    const routes = [route(HOST, 'navigate')]
    expect(routeViewOf(routes, '/h/host-1').pageRouteGrants[0]?.grants).not.toBe(routes[0]?.grants)
  })
})

describe('a route that declares an optional grant', () => {
  const declared = [
    { ...route(SESSION, 'navigate', 'storage'), optionalGrants: ['screencastBinary'] }
  ]

  it('is served on its required list alone, which is what decides the route', () => {
    expect(pageRoutesOf(declared)).toEqual([SESSION])
    expect(pageRoutesOf([{ ...declared[0], grants: ['navigate', 'aGrantFromTheFuture'] }])).toEqual(
      []
    )
  })

  it('grants the optional name as well, so the page can read it off its own init', () => {
    expect(grantsForRoute(declared, OPENED_SESSION)).toEqual([
      'navigate',
      'storage',
      'screencastBinary'
    ])
  })

  it('drops an optional name this shell does not implement, and serves the route anyway', () => {
    const fromTheFuture = [
      { ...route(SESSION, 'navigate', 'storage'), optionalGrants: ['aGrantFromTheFuture'] }
    ]
    expect(grantsForRoute(fromTheFuture, OPENED_SESSION)).toEqual(['navigate', 'storage'])
    expect(pageRoutesOf(fromTheFuture)).toEqual([SESSION])
  })

  it('publishes the same list to the page as it grants the session', () => {
    const view = routeViewOf(declared, OPENED_SESSION)
    expect(view.pageRouteGrants).toEqual([{ pathname: SESSION, grants: view.routeGrants }])
    expect(view.routeGrants).toEqual(['navigate', 'storage', 'screencastBinary'])
  })
})

/**
 * Old shell, new manifest. The loose manifest reader passes `optionalGrants` through, so an older
 * shell stays safe only because it publishes built pairs rather than forwarded entries.
 */
describe('a shell whose policy has never heard of the optional lane', () => {
  const loose = z.array(
    z.looseObject({
      pathname: z.string().min(1).max(255),
      grants: z.array(z.string().min(1).max(64))
    })
  )
  const written = [
    { ...route(SESSION, 'navigate', 'storage'), optionalGrants: ['screencastBinary'] }
  ]
  /** The older shell's reading of a route: its required list, narrowed, and no second lane. */
  const installedShellPolicy = (entry: { grants: readonly string[] }) =>
    entry.grants.filter((grant) => MOBILE_WEB_SHELL_GRANTS.some((known) => known === grant))

  it('is handed a manifest that really does carry the field', () => {
    const parsed = MobileWebBundleRouteSchema.safeParse(written[0])
    expect(parsed.success && parsed.data.optionalGrants).toEqual(['screencastBinary'])
  })

  it('still holds the field after its own reader, which passes unknown members through', () => {
    const read = loose.parse(written)
    expect(Object.hasOwn(read[0] ?? {}, 'optionalGrants')).toBe(true)
  })

  it('serves the route on its required list and grants nothing extra', () => {
    const read = loose.parse(written)
    expect(pageRoutesOf(read)).toEqual([SESSION])
    expect(installedShellPolicy(read[0] ?? { grants: [] })).toEqual(['navigate', 'storage'])
  })

  it('publishes pairs a strict schema takes, which is what keeps the session at all', () => {
    const pairs = routeViewOf(loose.parse(written), OPENED_SESSION).pageRouteGrants
    expect(BridgePageRouteGrantsSchema.safeParse(pairs).success).toBe(true)
  })

  it('is the only difference from this build, which reads the field and grants it', () => {
    expect(grantsForRoute(written, OPENED_SESSION)).toEqual([
      'navigate',
      'storage',
      'screencastBinary'
    ])
  })
})

it('keeps a wide host session bounded and gives overflow routes their own grants', () => {
  const sessionGrants = MOBILE_WEB_SHELL_GRANTS.filter(
    (grant) => grant !== 'native.file.handoff' && grant !== 'native.storage.read'
  ).slice(0, MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS)
  const filesPattern = '/h/[hostId]/files/[worktreeId]'
  const routes = [
    { pathname: '/h/[hostId]', grants: ['navigate'], canOwnHostArea: true },
    { pathname: filesPattern, grants: ['navigate'], optionalGrants: ['native.file.handoff'] },
    { pathname: '/h/[hostId]/session/[worktreeId]', grants: sessionGrants }
  ]
  const host = routeViewOf(routes, '/h/a', true)
  expect(host.routeGrants).toEqual([...sessionGrants, 'native.storage.read'])
  expect(host.pageRouteGrants).toContainEqual({
    pathname: filesPattern,
    grants: ['navigate', 'native.file.handoff']
  })
  expect(routeViewOf(routes, '/h/a/files/wt', true).routeGrants).toEqual([
    'navigate',
    'native.file.handoff'
  ])
  const updated = routeViewOf(
    routes.map((route) =>
      route.pathname === filesPattern
        ? { ...route, optionalGrants: ['native.file.handoff', 'native.storage.read'] }
        : route
    ),
    '/h/a',
    true
  )
  expect(updated.routeGrants).toEqual(host.routeGrants)
  expect(sameRouteView(host, updated)).toBe(false)
})

describe('why the page does not serve a route', () => {
  const reasonFor = (...args: Parameters<typeof pageRouteRefusalVerdict>) =>
    pageRouteRefusalVerdict(...args)?.reason

  it('blames the desktop on a wide layout when its page cannot own the host area', () => {
    const routes = [{ pathname: '/h/[hostId]', grants: [] }]
    expect(reasonFor(routes, '/h/a', true)).toBe('page-route-unlisted')
    expect(
      reasonFor([{ ...routes[0]!, grants: ['teleport'], canOwnHostArea: true }], '/h/a', true)
    ).toBe('page-route-grant-missing')
  })
})
