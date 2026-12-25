import type { Context } from '@quirky/plugin-sdk'
import {
  scopeAcquireResult,
  scopeChangesResult,
  scopeGetResult,
  scopeReleaseResult,
  scopeReportResult,
  scopeRequestDecisionResult,
  scopeStartWorkerResult,
  type ScopeAcquireRequest,
  type ScopeAcquireResult,
  type ScopeChangesResult,
  type ScopeGetResult,
  type ScopeReleaseRequest,
  type ScopeReleaseResult,
  type ScopeReportRequest,
  type ScopeReportResult,
  type ScopeRequestDecisionRequest,
  type ScopeRequestDecisionResult,
  type ScopeStartWorkerRequest,
  type ScopeStartWorkerResult
} from '../contracts/workstreams-scope-v1'
import {
  scopeTestMetadataResult,
  type ScopeTestMetadataRequest,
  type ScopeTestMetadataResult
} from '../contracts/workstreams-test-metadata-v1'
import {
  scopeDecisionStatusResult,
  type ScopeDecisionStatusRequest,
  type ScopeDecisionStatusResult
} from '../contracts/workstreams-decision-status-v1'
import type { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'

export type WorkstreamsScopePort = {
  get(projectKey: string, scopeId: string): Promise<ScopeGetResult>
  changes(
    projectKey: string,
    query: { scopeId?: string; cursor?: string; limit?: number }
  ): Promise<ScopeChangesResult>
  acquire(projectKey: string, req: ScopeAcquireRequest): Promise<ScopeAcquireResult>
  release(projectKey: string, req: ScopeReleaseRequest): Promise<ScopeReleaseResult>
  startWorker(projectKey: string, req: ScopeStartWorkerRequest): Promise<ScopeStartWorkerResult>
  report(projectKey: string, req: ScopeReportRequest): Promise<ScopeReportResult>
  requestDecision(
    projectKey: string,
    req: ScopeRequestDecisionRequest
  ): Promise<ScopeRequestDecisionResult>
  testMetadata(projectKey: string, req: ScopeTestMetadataRequest): Promise<ScopeTestMetadataResult>
  decisionStatus(
    projectKey: string,
    req: ScopeDecisionStatusRequest
  ): Promise<ScopeDecisionStatusResult>
}

export class ProviderUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`Workstreams provider unavailable: ${reason}`)
    this.name = 'ProviderUnavailableError'
  }
}

/** Calls the real `quirky.workstreams` API 2 plugin through declared scoped requests. */
export function createRequestScopePort(context: Pick<Context, 'requests'>): WorkstreamsScopePort {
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
    async get(projectKey, scopeId) {
      return scopeGetResult.parse(await send(projectKey, 'scope.get', { scopeId }))
    },
    async changes(projectKey, query) {
      return scopeChangesResult.parse(await send(projectKey, 'scope.changes', query))
    },
    async acquire(projectKey, req) {
      return scopeAcquireResult.parse(await send(projectKey, 'scope.acquire', req))
    },
    async release(projectKey, req) {
      return scopeReleaseResult.parse(await send(projectKey, 'scope.release', req))
    },
    async startWorker(projectKey, req) {
      return scopeStartWorkerResult.parse(await send(projectKey, 'scope.startWorker', req))
    },
    async report(projectKey, req) {
      return scopeReportResult.parse(await send(projectKey, 'scope.report', req))
    },
    async requestDecision(projectKey, req) {
      return scopeRequestDecisionResult.parse(await send(projectKey, 'scope.requestDecision', req))
    },
    async testMetadata(projectKey, req) {
      return scopeTestMetadataResult.parse(await send(projectKey, 'scope.testMetadata', req))
    },
    async decisionStatus(projectKey, req) {
      return scopeDecisionStatusResult.parse(await send(projectKey, 'scope.decisionStatus', req))
    }
  }
}

/** Wraps FakeWorkstreamsProvider as an async WorkstreamsScopePort for isolated testing. */
export function createFakeScopePort(provider: FakeWorkstreamsProvider): WorkstreamsScopePort {
  return {
    async get(projectKey, scopeId) {
      return scopeGetResult.parse(provider.handle(projectKey, 'scope.get', { scopeId }))
    },
    async changes(projectKey, query) {
      return scopeChangesResult.parse(provider.handle(projectKey, 'scope.changes', query))
    },
    async acquire(projectKey, req) {
      return scopeAcquireResult.parse(provider.handle(projectKey, 'scope.acquire', req))
    },
    async release(projectKey, req) {
      return scopeReleaseResult.parse(provider.handle(projectKey, 'scope.release', req))
    },
    async startWorker(projectKey, req) {
      return scopeStartWorkerResult.parse(provider.handle(projectKey, 'scope.startWorker', req))
    },
    async report(projectKey, req) {
      return scopeReportResult.parse(provider.handle(projectKey, 'scope.report', req))
    },
    async requestDecision(projectKey, req) {
      return scopeRequestDecisionResult.parse(
        provider.handle(projectKey, 'scope.requestDecision', req)
      )
    },
    async testMetadata(projectKey, req) {
      return scopeTestMetadataResult.parse(provider.handle(projectKey, 'scope.testMetadata', req))
    },
    async decisionStatus(projectKey, req) {
      return scopeDecisionStatusResult.parse(
        provider.handle(projectKey, 'scope.decisionStatus', req)
      )
    }
  }
}
