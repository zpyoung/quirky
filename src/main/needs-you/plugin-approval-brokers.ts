import type { PluginOwnerApprovalBroker } from '../plugins/plugin-owner-approvals'
import type { RuntimeConstructionServices } from '../runtime/construction/runtime-construction-services'

// apart from the approval source, whose alerts need Electron, so headless servers can load this
const brokers = new WeakMap<RuntimeConstructionServices, PluginOwnerApprovalBroker>()

export function bindPluginApprovalBroker(
  runtime: RuntimeConstructionServices,
  broker: PluginOwnerApprovalBroker
): void {
  brokers.set(runtime, broker)
}

/** The broker `needsYou.answer` resolves against on this runtime. */
export function pluginApprovalBrokerFor(
  runtime: RuntimeConstructionServices
): PluginOwnerApprovalBroker | null {
  return brokers.get(runtime) ?? null
}
