import { PairedLiveResourceStreams } from './paired-live-resource-streams'
import { PluginLiveResourceLeases } from './plugin-live-resource-leases'
import { PluginLiveSubscriptions } from './plugin-live-subscriptions'
import { PluginResourceCatalog } from './plugin-resource-catalog'
import { PluginResourceViews, type ResourceViewPorts } from './plugin-resource-views'

export function isLiveResourceMethod(method: string): boolean {
  return /^(?:liveResources|resourceCatalog|resourceViews)\./.test(method)
}

/** Plugin workers and paired devices read through the same subscriptions and limits. */
export class PluginLiveResourceHost {
  private readonly subscriptions: PluginLiveSubscriptions
  readonly leases: PluginLiveResourceLeases
  readonly streams: PairedLiveResourceStreams
  /** What the agents of a plugin's tools may find and read. */
  private readonly catalog: PluginResourceCatalog
  /** What those agents proposed to keep, and what the owner saved of it. */
  readonly views: PluginResourceViews

  /** Saved views are kept in `directory`. */
  constructor(directory: string, ports: ResourceViewPorts) {
    this.subscriptions = new PluginLiveSubscriptions(ports)
    this.leases = new PluginLiveResourceLeases(ports, this.subscriptions)
    this.streams = new PairedLiveResourceStreams(ports, this.subscriptions, ports.projects)
    this.catalog = new PluginResourceCatalog(ports, ports.audit)
    this.views = new PluginResourceViews(directory, ports)
  }

  /** Answers a worker's call for the running command behind it. */
  dispatch(...call: Parameters<PluginResourceViews['dispatch']>): Promise<unknown> {
    const [, method] = call
    if (method.startsWith('resourceViews.')) {
      return this.views.dispatch(...call)
    }
    return method.startsWith('resourceCatalog.')
      ? this.catalog.dispatch(...call)
      : this.leases.dispatch(...call)
  }

  /** Call after the approved plugins, their generations or their project grants changed. */
  reconcile(): void {
    this.leases.reconcile()
    this.subscriptions.reconcile()
  }

  close(): void {
    this.leases.close()
    this.streams.close()
    this.subscriptions.close()
  }
}
