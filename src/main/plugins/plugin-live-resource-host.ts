import { PairedLiveResourceStreams } from './paired-live-resource-streams'
import { PluginLiveResourceLeases } from './plugin-live-resource-leases'
import type { LiveResourcePorts } from './plugin-live-resources'
import { PluginLiveSubscriptions } from './plugin-live-subscriptions'
import type { ProjectIdentities } from './plugin-project-scopes'

/** Plugin workers and paired devices read through the same subscriptions and limits. */
export class PluginLiveResourceHost {
  private readonly subscriptions: PluginLiveSubscriptions
  readonly leases: PluginLiveResourceLeases
  readonly streams: PairedLiveResourceStreams

  constructor(ports: LiveResourcePorts, catalog?: () => Promise<ProjectIdentities>) {
    this.subscriptions = new PluginLiveSubscriptions(ports)
    this.leases = new PluginLiveResourceLeases(ports, this.subscriptions)
    this.streams = new PairedLiveResourceStreams(ports, this.subscriptions, catalog)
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
