// The session route owns capture; the root owns only the presentation that stays visible while the
// session stays mounted underneath, and only a session screen can start a dictation.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  mobileWebAppModuleClosure,
  mobileWebAppRouteClosure
} from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { MOBILE_WEB_PAGE_ROUTES } from './mobile-web-page-routes.mjs'
import { MobileWebBundleRouteSchema } from '../../src/shared/mobile-web-bundle/manifest-contract'

/** The mobile install: the closure builds need it, and so does anything that imports a mobile
 *  module, because transforming one resolves `mobile/tsconfig.json` and its Expo base. */
const bundles = mobileWebAppDependenciesPresent()
const describeClosure = bundles ? describe : describe.skip

/** The seam, as the web build resolves it: `.web.ts` wins under the builder's resolveExtensions. */
const SEAM = 'src/platform/audio-capture/dictation-capture.web.ts'
const DICTATION_START = 'src/session/use-mobile-session-native-chat-dictation.ts'

/** The heavy host the session route mounts: speech RPC and audio capture live behind it. */
const HOST = 'src/dictation/mobile-dictation-host.tsx'

/** The light bridge at the page root: it re-provides the session host's presentation, and nothing else. */
const PRESENTATION = 'src/dictation/mobile-dictation-presentation.tsx'

/** The pill the root floats above every route while a session-mounted capture keeps running. */
const PILL = 'src/dictation/MobileDictationPill.tsx'

/** The native half, which must resolve out of a page closure rather than sit in it unused. */
const NATIVE_SEAM = 'src/platform/audio-capture/dictation-capture.ts'

/** Every verb the seam calls. Named here so the rule below is the census's own answer and not a
 *  second list to keep true; `bridge-audio-verbs.test.ts` pins them against the verb table. */
const DICTATION_GRANTS = ['native.audio.start', 'native.audio.read', 'native.audio.stop']

/** Native modules the seam exists to keep out: importing either reaches a JSI binding, and their
 *  web builds are a denied microphone and a no-op screen lock. */
const NATIVE_AUDIO_MODULES = ['@quirky/expo-two-way-audio', 'expo-keep-awake']

const SESSION_PATHNAME = '/h/[hostId]/session/[worktreeId]'
const SESSION = 'app/h/[hostId]/session/[worktreeId].tsx'

/**
 * One closure per route module, built once.
 *
 * Every call to `mobileWebAppRouteClosure` is a full esbuild metafile build of the route, and the
 * cases below ask about six modules across nine of them. Unmemoised this file did fifteen builds and
 * its CPU tipped two timing-sensitive neighbours in this shard over — a benchmark whose child had
 * 100 ms to write a pid file, and a census globbing a scratch tree another test was removing. Both
 * are fragile without this file and neither is reached by it; the load was the difference.
 */
const closures = new Map()

function closureOf(routeModule) {
  const built = closures.get(routeModule) ?? mobileWebAppRouteClosure(routeModule)
  closures.set(routeModule, built)
  return built
}

/** Resolved from `mobile/`, which is the tree the bundler resolves the closure out of: this suite
 *  runs at the repo root, where neither package is installed. */
function resolveFromMobile(specifier) {
  return createRequire(new URL('../../mobile/package.json', import.meta.url)).resolve(specifier)
}

/** The route module a registered pathname is served from, the way expo-router files are named. */
function routeModule(pathname) {
  const withoutRoot = pathname.replace(/^\//, '')
  const last = withoutRoot.split('/').at(-1)
  return last === '[hostId]' ? `app/${withoutRoot}/index.tsx` : `app/${withoutRoot}.tsx`
}

/** A route that can start dictation needs all three grants; presentation alone at the root needs none. */
function dictationGrantsNeeded(closure) {
  return closure.local.includes(DICTATION_START) ? DICTATION_GRANTS : []
}

/**
 * The rule, as one function both the check and its control drive.
 *
 * Every grant a route's own closure needs and its entry does not name, as `<pathname> needs
 * <grant>`. One implementation, because a control that re-implemented the filter would prove the
 * control works and say nothing about the rule.
 */
async function grantsMissingForRoutes(routes) {
  const missing = []
  for (const route of routes) {
    const closure = await closureOf(routeModule(route.pathname))
    for (const grant of dictationGrantsNeeded(closure)) {
      if (!route.grants.includes(grant)) {
        missing.push(`${route.pathname} needs ${grant}`)
      }
    }
  }
  return missing
}

describeClosure(
  'the routes that can start dictation',
  () => {
    it('holds every registered page route to the grants its own closure needs', async () => {
      expect(await grantsMissingForRoutes(MOBILE_WEB_PAGE_ROUTES)).toEqual([])
    })

    it('only starts dictation from the session route', async () => {
      const reaching = []
      for (const route of MOBILE_WEB_PAGE_ROUTES) {
        const closure = await closureOf(routeModule(route.pathname))
        if (closure.local.includes(DICTATION_START)) {
          reaching.push(route.pathname)
        }
        // Capture is the session route's alone; every page closure carries the root's
        // presentation (the route closure mounts the web root layout above the route).
        const isSession = route.pathname === SESSION_PATHNAME
        expect(closure.local.includes(SEAM), route.pathname).toBe(isSession)
        expect(closure.local.includes(HOST), route.pathname).toBe(isSession)
        expect(closure.local, route.pathname).toContain(PRESENTATION)
        expect(closure.local, route.pathname).toContain(PILL)
      }
      expect(reaching).toEqual([SESSION_PATHNAME])
    })

    it('reds the same rule when the session route is registered without them', async () => {
      expect(
        await grantsMissingForRoutes([
          { pathname: SESSION_PATHNAME, grants: ['navigate', 'storage'] }
        ])
      ).toEqual(DICTATION_GRANTS.map((grant) => `${SESSION_PATHNAME} needs ${grant}`))
      expect(
        await grantsMissingForRoutes([
          { pathname: SESSION_PATHNAME, grants: ['navigate', 'storage', ...DICTATION_GRANTS] }
        ])
      ).toEqual([])
      expect(
        MobileWebBundleRouteSchema.safeParse({
          pathname: SESSION_PATHNAME,
          grants: DICTATION_GRANTS
        }).success
      ).toBe(true)
    })

    it('keeps capture in the session route and only its presentation in the root', async () => {
      const root = await mobileWebAppModuleClosure(['app/_layout'])
      const session = await closureOf(SESSION)
      // The root owns the still-visible presentation: the bridge state and the pill layer float
      // above every route while the session screen stays mounted underneath in its stack.
      expect(root.local).toContain(PRESENTATION)
      expect(root.local).toContain(PILL)
      // The session route owns capture: the heavy host, the seam it opens, and the delivery and
      // setup paths only the starting screen loads never enter the root closure.
      for (const module of [
        SEAM,
        HOST,
        'src/hooks/use-mobile-dictation.ts',
        'src/hooks/mobile-dictation-audio-chunk.ts',
        'src/dictation/mobile-dictation-away-insert.ts',
        'src/dictation/mobile-dictation-model-operations.ts',
        'src/dictation/mobile-dictation-setup.ts'
      ]) {
        expect(session.local, module).toContain(module)
        expect(root.local, module).not.toContain(module)
      }
      expect(root.local).not.toContain(NATIVE_SEAM)
    })

    it('carries the seam and not the native audio chain it stands in for', async () => {
      const closure = await closureOf(SESSION)
      expect(closure.local).toContain(SEAM)
      expect(closure.local).not.toContain(NATIVE_SEAM)
      for (const absent of NATIVE_AUDIO_MODULES) {
        // The precondition for reading an absence: the package is installed, so the substring below
        // would match if the closure carried it. Without this the case passes on a typo.
        expect(() => resolveFromMobile(`${absent}/package.json`), absent).not.toThrow()
        expect(
          closure.modules.filter((module) => module.includes(`/${absent}/`)),
          absent
        ).toEqual([])
      }
      // The hook above the seam is still in the closure, so the absences above are the seam's work
      // and not dictation having left the page.
      expect(closure.local).toContain('src/hooks/use-mobile-dictation.ts')
      expect(closure.local).toContain('src/hooks/mobile-dictation-audio-chunk.ts')
    })
  },
  240_000
)

describe('the census rule itself', () => {
  it('names a route module for every registered pathname', () => {
    expect(MOBILE_WEB_PAGE_ROUTES.map((route) => routeModule(route.pathname))).toEqual([
      'app/h/[hostId]/index.tsx',
      'app/h/[hostId]/agent-history/[worktreeId].tsx',
      'app/h/[hostId]/tasks.tsx',
      'app/h/[hostId]/accounts.tsx',
      'app/h/[hostId]/files/[worktreeId].tsx',
      'app/h/[hostId]/files/preview/[worktreeId].tsx',
      'app/h/[hostId]/source-control/[worktreeId].tsx',
      'app/h/[hostId]/review/[worktreeId].tsx',
      'app/h/[hostId]/session/[worktreeId].tsx'
    ])
  })

  it('asks for all three grants or none, never a subset', () => {
    expect(dictationGrantsNeeded({ local: [SEAM, DICTATION_START] })).toEqual(DICTATION_GRANTS)
    expect(dictationGrantsNeeded({ local: [SEAM] })).toEqual([])
    // Presentation at the root, with no way to start, asks for nothing either.
    expect(dictationGrantsNeeded({ local: [PRESENTATION, PILL] })).toEqual([])
  })

  it('declares the audio grants on the session route alone and no speech grant elsewhere', () => {
    for (const route of MOBILE_WEB_PAGE_ROUTES) {
      const isSession = route.pathname === SESSION_PATHNAME
      const declared = DICTATION_GRANTS.filter((grant) => route.grants.includes(grant))
      const optional = DICTATION_GRANTS.filter((grant) =>
        (route.optionalGrants ?? []).includes(grant)
      )
      // Required on the session route, which alone can start capture; neither lane anywhere else,
      // including the root-presented pill on routes that cannot start a dictation.
      expect(declared, route.pathname).toEqual(isSession ? DICTATION_GRANTS : [])
      expect(optional, route.pathname).toEqual([])
      if (!isSession) {
        expect([...route.grants, ...(route.optionalGrants ?? [])], route.pathname).not.toContain(
          'native.speech.act'
        )
      }
    }
  })

  /**
   * Gated on the mobile install, not merely deferred behind `import()`.
   *
   * A dynamic import defers *when* the module loads, not what loading costs. Vite transforms the
   * file at that moment and resolves the nearest `tsconfig.json` for it, which is
   * `mobile/tsconfig.json`, which extends `expo/tsconfig.base.json`. On the root-only shard that
   * package is not installed and the transform throws `TSConfckParseError` — reproduced by moving
   * `mobile/node_modules` aside and running this file from the repo root, which is what
   * `test / tests node 24 1/8` does. So the dependency gate is the only thing that keeps a mobile
   * module off that shard, and it is the same gate `describeClosure` above uses.
   */
  it.skipIf(!bundles)(
    'names only verbs the shell actually serves, read from its own table',
    async () => {
      // A grant must be both listed in the manifest contract and implemented by the shell.
      const { BRIDGE_NATIVE_VERB_NAMES } =
        await import('../../mobile/src/mobile-web-shell/bridge/bridge-native-verbs')
      expect(new Set(DICTATION_GRANTS).size).toBe(3)
      for (const grant of DICTATION_GRANTS) {
        expect(BRIDGE_NATIVE_VERB_NAMES, grant).toContain(grant)
        expect(
          MobileWebBundleRouteSchema.safeParse({ pathname: '/h', grants: [grant] }).success,
          grant
        ).toBe(true)
      }
    }
  )
})

/** Kept so a reader can find the tree this ran against without a machine path in the file. */
export const MOBILE_DIR = fileURLToPath(new URL('../../mobile/', import.meta.url))
