import { WORKSTREAMS_CHANGED_CHANNEL } from '../../shared/fork-workstreams/workstreams-bridge-contract'

type WorkstreamChangeSource = { onChanged(listener: (id: string) => void): () => void }

type WorkstreamChangeSinks = {
  /** Sends to the app window(s); absent on a headless host. */
  send?: (channel: string, payload: unknown) => void
  /** Tells paired clients to refetch; a failure must never fail the change itself. */
  notifyRemoteClients: () => void
}

/** Announces every workstream change to the window and to paired clients. */
export function forwardWorkstreamChanges(
  service: WorkstreamChangeSource,
  sinks: WorkstreamChangeSinks
): () => void {
  return service.onChanged((id) => {
    sinks.send?.(WORKSTREAMS_CHANGED_CHANNEL, { id })
    try {
      sinks.notifyRemoteClients()
    } catch (error) {
      console.error('[workstreams] failed to notify remote clients of a change', error)
    }
  })
}
