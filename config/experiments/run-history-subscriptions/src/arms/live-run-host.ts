import { reportRunChanges } from '../../../../../plugins/pipelines/src/worker-live-runs'
import pipelinesManifest from '../../../../../plugins/pipelines/quirky-plugin.json'
import type { ValidDiscoveredPlugin } from '../../../../../src/main/plugins/plugin-discovery'
import type { PluginWorkerHandle } from '../../../../../src/main/plugins/plugin-host-process'
import { PluginLiveResourceHost } from '../../../../../src/main/plugins/plugin-live-resource-host'
import {
  readResourceRequest,
  type ResourceCursor
} from '../../../../../src/packages/plugin-sdk/live-resources'
import {
  liveResourceNextResult,
  liveResourceSubscribeResult
} from '../../../../../src/shared/plugins/live-resources'
import type { PluginInvocation } from '../../../../../src/shared/plugins/plugin-host-protocol'
import { pluginManifestSchema } from '../../../../../src/shared/plugins/plugin-manifest'
import {
  requireGrant,
  type ArmHost,
  type ObserverRequest,
  type ProjectCommit
} from './subscription-arm.ts'

/** One answer of the provider: how far it covers the project's changes, and what it cost. */
type ProviderRead = { sequence: number; computeMs: number }

/**
 * The app's own live resource host between the shipped Pipelines provider and a consumer. Only the
 * processes around it are left out, as they are for `cursor-reads`.
 */
export class LiveRunHost {
  /** Provider reads by resource type. */
  readonly providerReads = new Map<string, number>()
  readonly #projects: string[] = []
  readonly #reads = new Map<string, ProviderRead>()
  readonly #plugins = new Map<string, ValidDiscoveredPlugin>()
  readonly #provider: ValidDiscoveredPlugin
  readonly #live: PluginLiveResourceHost

  constructor(private readonly host: ArmHost) {
    const worker: PluginWorkerHandle = {
      commands: [],
      invokeCommand: async (_command, input, invocation) => this.#answer(input, invocation),
      deliverEvent() {},
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      async dispose() {},
      kill() {},
      onExit() {}
    }
    // The folder is for saved views, which no panel here opens.
    this.#live = new PluginLiveResourceHost('/profile', {
      find: (key) => this.#plugins.get(key),
      approved: (plugin) => this.#plugins.has(plugin.pluginKey),
      ensure: async () => worker
    })
    this.#provider = this.install(pipelinesManifest)
  }

  install(manifest: object): ValidDiscoveredPlugin {
    const text = JSON.stringify(manifest).replace('__FIRST_V2_HOST__', '2.0.0')
    const parsed = pluginManifestSchema.parse(JSON.parse(text))
    const pluginKey = `${parsed.publisher}.${parsed.id}`
    const plugin = {
      pluginKey,
      rootDir: '/plugin',
      manifest: parsed,
      consentFingerprint: '',
      contentHash: null,
      generation: 'installed',
      projectScopes: this.#projects,
      isDev: false
    }
    this.#plugins.set(pluginKey, plugin)
    return plugin
  }

  grantProject(projectKey: string): void {
    if (!this.#projects.includes(projectKey)) {
      this.#projects.push(projectKey)
    }
  }

  /** What `ctx.liveResources` does for a command that `request`'s owner runs in one panel. */
  reader(plugin: ValidDiscoveredPlugin, request: ObserverRequest) {
    const call = {
      check: () => requireGrant(this.host, request),
      caller: { ...request.caller, projectKeys: [request.projectKey] }
    }
    const { leases } = this.#live
    return {
      subscribe: async (input: object) =>
        liveResourceSubscribeResult.parse(
          await leases.dispatch(plugin, 'liveResources.subscribe', input, call)
        ),
      next: async (input: object) =>
        liveResourceNextResult.parse(
          await leases.dispatch(plugin, 'liveResources.next', input, call)
        ),
      release: async (input: object) => {
        await leases.dispatch(plugin, 'liveResources.release', input, call)
        return null
      }
    }
  }

  committed({ changes }: ProjectCommit): void {
    reportRunChanges(
      {
        liveResources: {
          changed: async (signal) => {
            await this.#live.leases.dispatch(this.#provider, 'liveResources.changed', signal, {
              check() {}
            })
            return null
          }
        }
      },
      changes
    )
  }

  /** The provider's read behind a frame of a run. */
  readBehind(projectKey: string, runId: string, { revision }: ResourceCursor): ProviderRead {
    const read = this.#reads.get(JSON.stringify([projectKey, 'run', runId, revision]))
    if (!read) {
      throw new Error('No provider read has this revision')
    }
    return read
  }

  #answer(input: unknown, invocation: PluginInvocation | undefined): object {
    const request = readResourceRequest(input)
    const projectKey = invocation?.projectKeys[0]
    if (projectKey === undefined) {
      throw new Error('scope_denied')
    }
    const { type, key } = request
    this.providerReads.set(type, (this.providerReads.get(type) ?? 0) + 1)
    const started = performance.now()
    const frame = this.host.reads.live(projectKey, request)
    const computeMs = performance.now() - started
    if (frame.kind !== 'missing') {
      this.#reads.set(JSON.stringify([projectKey, type, key, frame.cursor.revision]), {
        sequence: this.host.reads.sequence(projectKey),
        computeMs
      })
    }
    return frame
  }
}
