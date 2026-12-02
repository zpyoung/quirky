import type { WorkstreamsBridge } from '../../../shared/fork-workstreams/workstreams-bridge-contract'
import type {
  Workstream,
  WorkstreamGetResult,
  WorkstreamListResult
} from '../../../shared/fork-workstreams/workstream-types'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'

const REQUIRED_BRIDGE_METHODS = ['list', 'get', 'onChanged']

// only the methods the store reads are checked; the rest belong to UI that ships with the preload
function isWorkstreamsBridge(value: unknown): value is WorkstreamsBridge {
  return (
    typeof value === 'object' &&
    value !== null &&
    REQUIRED_BRIDGE_METHODS.every((method) => typeof Reflect.get(value, method) === 'function')
  )
}

/** A workstream with the live worker count its owning host reported alongside it. */
export type WorkstreamWithLiveWorkers = { workstream: Workstream; liveWorkerCount: number }

/** The preload workstreams bridge, or null when this build or window does not expose one. */
export function getWorkstreamsBridge(): WorkstreamsBridge | null {
  const api: unknown = typeof window === 'undefined' ? undefined : window.api
  if (typeof api !== 'object' || api === null) {
    return null
  }
  const bridge: unknown = Reflect.get(api, 'workstreams')
  return isWorkstreamsBridge(bridge) ? bridge : null
}

function isRefusal(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    (error.code === 'method_not_found' || error.code === 'forbidden')
  )
}

/**
 * Active workstreams owned by one paired runtime host. A host that predates the methods or refuses
 * the caller contributes nothing; any other failure propagates so the caller can keep what it
 * already has for that host.
 */
export async function readRuntimeWorkstreams(
  environmentId: string
): Promise<WorkstreamWithLiveWorkers[]> {
  const target = { kind: 'environment', environmentId } as const
  try {
    const listed = await callRuntimeRpc<WorkstreamListResult>(target, 'workstream.list', {})
    return await Promise.all(
      listed.workstreams
        .filter((summary) => summary.archivedAt === null)
        .map((summary) =>
          callRuntimeRpc<WorkstreamGetResult>(target, 'workstream.get', { id: summary.id })
        )
    )
  } catch (error) {
    if (isRefusal(error)) {
      return []
    }
    throw error
  }
}

/** One workstream from the paired host that owns it. */
export function readRuntimeWorkstream(
  environmentId: string,
  id: string
): Promise<WorkstreamGetResult> {
  return callRuntimeRpc<WorkstreamGetResult>(
    { kind: 'environment', environmentId },
    'workstream.get',
    { id }
  )
}
