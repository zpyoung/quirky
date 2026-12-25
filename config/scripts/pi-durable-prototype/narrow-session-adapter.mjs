import { reconcileSubmissions } from '../../../src/main/native-chat/agent-session-journal/journal-submission-reconciler.ts'
import { startWorker } from './worker-process.mjs'

/**
 * The narrow alternative to ACP: the structured-session verbs over the worker's own requests, with
 * Quirky's client message id as the durable request id. It covers the verbs the comparison needs,
 * not the whole `StructuredAgentSessionAdapter` contract.
 */
export function openNarrowSessionAdapter(directory, options) {
  let worker
  const ask = async (op, params) => {
    const { result, error } = await worker.request(op, params)
    if (error) {
      throw Object.assign(new Error(error.name), error)
    }
    return result
  }
  return {
    async acquire(extra) {
      worker = startWorker(directory, { ...options, ...extra })
      return (await worker.started()).type
    },
    open: () => ask('resume'),
    async dispatch({ clientMessageId, text, steer = false }) {
      try {
        const whenBusy = steer ? 'steer' : 'followUp'
        const saved = await ask('submit', { requestId: clientMessageId, text, whenBusy })
        if (saved.outcome === 'conflict') {
          return { state: 'rejected', reason: saved.outcome }
        }
        const { id } = saved
        const providerIdentity = { provider: 'pi-durable', submissionId: id }
        return { state: 'accepted', providerIdentity }
      } catch (error) {
        return { state: 'unknown', reason: error.name }
      }
    },
    /** One read by exact id per send in doubt; the owner lease makes an absent one final. */
    async providerHistoryWindow(clientMessageIds) {
      const items = []
      for (const clientMessageId of clientMessageIds) {
        const { id, status } = await ask('lookup', { requestId: clientMessageId })
        if (status !== 'absent') {
          items.push({ providerItemId: String(id), clientMessageId, payloadFingerprint: null })
        }
      }
      return { items, boundaryConsistent: true, turnInFlight: false }
    },
    async reconcile(submissions) {
      const history = await this.providerHistoryWindow(
        submissions.map(({ clientMessageId }) => clientMessageId)
      )
      return reconcileSubmissions({ submissions, history })
    },
    state: () => ask('state'),
    pendingApprovals: () => ask('pendingApprovals'),
    answerPrompt: ({ taskId, operation, allow }) => ask('approve', { taskId, operation, allow }),
    deliverCi: (status) => ask('deliverCi', { status }),
    cancelTurn: () => ask('stop'),
    until: (check, what) => worker.until(check, what),
    held: (point) => worker.held(point),
    kill: () => worker.kill()
  }
}
