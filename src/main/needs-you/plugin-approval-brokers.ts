import type {
  OwnerApprovalsPort,
  PluginOwnerApprovalBroker
} from '../plugins/plugin-owner-approvals'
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

const attentions = new WeakMap<RuntimeConstructionServices, OwnerApprovalsPort>()

export function bindPluginApprovalAttention(
  runtime: RuntimeConstructionServices,
  port: OwnerApprovalsPort
): void {
  attentions.set(runtime, port)
}

/** The Needs You surface a host-side submission shows through, on this runtime. */
export function pluginApprovalAttentionFor(
  runtime: RuntimeConstructionServices
): OwnerApprovalsPort | undefined {
  return attentions.get(runtime)
}
