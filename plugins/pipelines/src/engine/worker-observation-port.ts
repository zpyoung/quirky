import type { Context } from '@quirky/plugin-sdk'
import {
  scopeAnswerWorkerResult,
  scopeInterruptWorkerResult,
  scopeObserveWorkerResult,
  type ScopeAnswerWorkerRequest,
  type ScopeAnswerWorkerResult,
  type ScopeInterruptWorkerRequest,
  type ScopeInterruptWorkerResult,
  type ScopeObserveWorkerRequest,
  type ScopeObserveWorkerResult
} from '../contracts/workstreams-scope-worker-observation-v1'
import { ProviderUnavailableError } from './scope-port'

/**
 * Lease-bound worker observation and interrupt, as Pipelines consumes it. A missing
 * provider (an older Workstreams without these v1 calls) answers as unavailable, which
 * the monitor treats as "skip this tick" rather than as a worker state.
 */
export type WorkerObservationPort = {
  observeWorker(
    projectKey: string,
    req: ScopeObserveWorkerRequest
  ): Promise<ScopeObserveWorkerResult>
  interruptWorker(
    projectKey: string,
    req: ScopeInterruptWorkerRequest
  ): Promise<ScopeInterruptWorkerResult>
  answerWorker(projectKey: string, req: ScopeAnswerWorkerRequest): Promise<ScopeAnswerWorkerResult>
}

/** Calls the real `quirky.workstreams` API 2 plugin through declared scoped requests. */
export function createRequestWorkerObservationPort(
  context: Pick<Context, 'requests'>
): WorkerObservationPort {
  const send = async (projectKey: string, name: string, input: Record<string, unknown>) => {
    const res = await context.requests.send({
      pluginKey: 'quirky.workstreams',
      name,
      version: 1,
      projectKey,
      // the host's JSON document contract rejects keys whose value is undefined
      input: JSON.parse(JSON.stringify(input))
    })
    if (!res.available) {
      throw new ProviderUnavailableError(res.reason)
    }
    return res.result
  }
  return {
    async observeWorker(projectKey, req) {
      return scopeObserveWorkerResult.parse(await send(projectKey, 'scope.observeWorker', req))
    },
    async interruptWorker(projectKey, req) {
      return scopeInterruptWorkerResult.parse(await send(projectKey, 'scope.interruptWorker', req))
    },
    async answerWorker(projectKey, req) {
      return scopeAnswerWorkerResult.parse(await send(projectKey, 'scope.answerWorker', req))
    }
  }
}
