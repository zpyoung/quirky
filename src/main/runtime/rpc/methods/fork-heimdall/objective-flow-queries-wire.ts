import { HEIMDALL_OBJECTIVE_FLOW_QUERIES_RUNTIME_CAPABILITY } from '../../../../../shared/fork-heimdall/capability'
import { ObjectiveEnrollmentPayloadSchema } from '../../../../../shared/fork-heimdall-objective/contract-types'
import type { WatcherListEntry } from '../../../../../shared/fork-heimdall/watcher-types'
import type { RpcContext } from '../../core'

/** A reader compiled before `flowQueries` rejects an objective that has it. */
export function readsFlowQueries({
  clientKind,
  clientCapabilities
}: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>): boolean {
  return (
    clientKind === undefined ||
    clientCapabilities?.includes(HEIMDALL_OBJECTIVE_FLOW_QUERIES_RUNTIME_CAPABILITY) === true
  )
}

export function withoutFlowQueries(entry: WatcherListEntry): WatcherListEntry {
  const { enrollment } = entry
  if (enrollment.kind !== 'objective') {
    return entry
  }
  const parsed = ObjectiveEnrollmentPayloadSchema.safeParse(enrollment.kindPayload)
  if (!parsed.success || parsed.data.flowQueries === undefined) {
    return entry
  }
  const { flowQueries: _flowQueries, ...kindPayload } = parsed.data
  return { ...entry, enrollment: { ...enrollment, kindPayload } }
}
