import type { LiveResourcePorts } from './live-resource-grants'
import { PairedLiveResourceStreams } from './paired-live-resource-streams'
import { PluginLiveResourceLeases } from './plugin-live-resource-leases'
import { PluginLiveSubscriptions } from './plugin-live-subscriptions'
import type { ProjectIdentities } from './plugin-project-scopes'
import { PluginResourceCatalog, type CatalogAudit } from './plugin-resource-catalog'

/** Plugin workers and paired devices read through the same subscriptions and limits. */
export class PluginLiveResourceHost {
  private readonly subscriptions: PluginLiveSubscriptions
  readonly leases: PluginLiveResourceLeases
  readonly streams: PairedLiveResourceStreams
  /** What the agents of a plugin's tools may find and read. */
  private readonly catalog: PluginResourceCatalog

  constructor(
    ports: LiveResourcePorts,
    projects?: () => Promise<ProjectIdentities>,
    audit?: CatalogAudit
  ) {
    this.subscriptions = new PluginLiveSubscriptions(ports)
    this.leases = new PluginLiveResourceLeases(ports, this.subscriptions)
    this.streams = new PairedLiveResourceStreams(ports, this.subscriptions, projects)
    this.catalog = new PluginResourceCatalog(ports, audit)
  }

  /** Answers a worker's call for the running command behind it. */
  dispatch(...call: Parameters<PluginLiveResourceLeases['dispatch']>): Promise<unknown> {
    const [, method] = call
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
