import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { checkAvailability } from '../../../src/main/plugins/plugin-requests'
import {
  qualifiedPluginKey,
  type PluginManifest
} from '../../../src/shared/plugins/plugin-manifest'
import type { ObservedRequest } from '../recovery/observed-requests'

/** A route kept with no caller. It goes when a caller arrives or the route does. */
export type UncalledRoute = { route: string; reason: string }

const uncalled = (pluginKey: string, reason: string, routes: string[]): UncalledRoute[] =>
  routes.map((route) => ({ route: `${pluginKey} ${route}`, reason }))

/** Published routes that no packed plugin asks for yet. */
export const UNCALLED_ROUTES: readonly UncalledRoute[] = [
  ...uncalled(
    'quirky.issues',
    'Published with the tracker plugin; its named consumers never ask.',
    ['search@1', 'changes@1', 'link@1', 'reserve@1', 'commit@1', 'release@1']
  ),
  ...uncalled(
    'quirky.pipelines',
    'Published when Pipelines left the host, for Run History, Workstreams and Avatar.',
    ['definitions.get@1', 'definitions.revisions@1', 'definitions.proposeEdit@1', 'runs.stop@1']
  ),
  ...uncalled(
    'quirky.pipelines',
    'For the repair comparison in Evaluations, which does not ask yet. Agents and Run History do.',
    ['runs.rechecks@1', 'rechecks.report@1']
  ),
  ...uncalled('quirky.code-intelligence', 'Answers the host and its people, not another plugin.', [
    'trace_flow@1',
    'change_impact@1',
    'compare_behavior@1',
    'find_verification_gaps@1',
    'find_behavior_drift@1',
    'analyze_failure@1',
    'observation_status@1',
    'read_observations@1',
    'match_observations@1',
    'index_pinned_tree@1',
    'saved_indexes@1',
    'open_context@1'
  ]),
  ...uncalled(
    'quirky.code-intelligence',
    'Evaluations is its only consumer and does not ask yet.',
    ['behavior_drift_counts@1']
  ),
  ...uncalled('quirky.project-resources', 'Read by the phone, through the host.', [
    'resources.summaries@1',
    'resources.detail@1'
  ]),
  ...uncalled('quirky.project-resources', 'Asked by the host before a drafted loop starts.', [
    'loops.verifyDraft@1'
  ]),
  ...uncalled('quirky.ownership', 'The lookup pilot names consumers that do not ask yet.', [
    'lookup@1'
  ])
]

const PROJECT = 'project:contracts'

const routeName = (pluginKey: string, { name, version }: { name: string; version: number }) =>
  `${pluginKey} ${name}@${version}`

function granted(manifest: PluginManifest): ValidDiscoveredPlugin {
  const pluginKey = qualifiedPluginKey(manifest)
  return {
    pluginKey,
    manifest,
    projectScopes: [PROJECT],
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: pluginKey,
    generation: 'packed'
  }
}

type RouteAnswer = 'available' | 'not_enabled' | 'incompatible' | 'not_a_consumer'

/**
 * What stops these releases from working together once every grant is given: a request to a provider
 * that isn't here or serves no shared version, a provider that leaves its caller out, a second hop its
 * provider never declares, and a provided route nobody asks for.
 */
export function contractProblems(
  manifests: Iterable<PluginManifest>,
  exceptions: readonly UncalledRoute[] = []
): string[] {
  const plugins = new Map([...manifests].map(granted).map((plugin) => [plugin.pluginKey, plugin]))
  const answerFor = (
    caller: ValidDiscoveredPlugin,
    request: { pluginKey: string; name: string; version: number }
  ): RouteAnswer => {
    const { pluginKey, name, version } = request
    try {
      const answer = checkAvailability(
        caller,
        { pluginKey, projectKey: PROJECT, name, version },
        (key) => plugins.get(key),
        () => true
      )
      return 'reason' in answer ? answer.reason : 'available'
    } catch {
      return 'not_a_consumer'
    }
  }
  const problems: string[] = []
  const asked = new Set<string>()
  for (const caller of plugins.values()) {
    const requests = caller.manifest.contributes.requests ?? []
    for (const request of requests) {
      const route = routeName(request.pluginKey, request)
      asked.add(route)
      const answer = answerFor(caller, request)
      // A caller may ask for a newer version first, as long as the provider answers another one.
      const negotiated =
        answer === 'incompatible' &&
        requests.some(
          (other) =>
            other.pluginKey === request.pluginKey &&
            other.name === request.name &&
            answerFor(caller, other) === 'available'
        )
      if (answer !== 'available' && !negotiated) {
        problems.push(`${caller.pluginKey}: ${route} is ${answer}`)
      }
      const provider = plugins.get(request.pluginKey)
      for (const hop of request.dependencies ?? []) {
        const declared = provider?.manifest.contributes.requests?.some(
          (own) => routeName(own.pluginKey, own) === routeName(hop.pluginKey, hop)
        )
        if (provider && !declared) {
          problems.push(
            `${caller.pluginKey}: ${route} allows ${routeName(hop.pluginKey, hop)}, which its provider never asks for`
          )
        }
      }
    }
  }
  const provided = new Set(
    [...plugins.values()].flatMap(({ pluginKey, manifest }) =>
      (manifest.contributes.provides ?? []).map((route) => routeName(pluginKey, route))
    )
  )
  const excused = new Set(exceptions.map(({ route }) => route))
  for (const route of provided) {
    if (!asked.has(route) && !excused.has(route)) {
      problems.push(`${route}: no packed plugin calls this handler`)
    }
  }
  for (const { route, reason } of exceptions) {
    if (!reason) {
      problems.push(`${route}: say why this handler has no caller`)
    }
    if (asked.has(route) || !provided.has(route)) {
      problems.push(`${route}: remove the exception, it no longer applies`)
    }
  }
  return problems.sort()
}

/** Routes a workflow is meant to use that no worker asked for, or that nothing answered. */
export function unansweredRoutes(
  expected: readonly string[],
  requests: readonly ObservedRequest[]
): string[] {
  const answered = new Set(
    requests
      .filter(({ outcome }) => outcome === 'answered')
      .map(({ consumer, route }) => `${consumer} -> ${route}`)
  )
  return expected.filter((route) => !answered.has(route))
}
