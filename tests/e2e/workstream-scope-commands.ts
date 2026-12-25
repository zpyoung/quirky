import { expect, vi } from 'vitest'
import { WorkstreamCoordination } from '../../plugins/workstreams/src/domain/workstream-coordination'
import { WorkstreamDecisions } from '../../plugins/workstreams/src/domain/workstream-decisions'
import { WorkstreamLifecycle } from '../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from '../../plugins/workstreams/src/providers/scope-provider'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import type { PluginWorkerHandle } from '../../src/main/plugins/plugin-host-process'
import type { PluginWorkflows } from '../../src/main/plugins/plugin-workflows'
import {
  executionLeaseAcquireResult,
  executionLeaseReleaseResult,
  executionLeaseStatusResult,
  executionLeaseUpdateResult
} from '../../src/shared/plugins/execution-leases'
import { sessionLaunchResult } from '../../src/shared/plugins/session-operations'

/** Answers one project's scope requests with the real Workstreams provider, on a real host. */
export function workstreamScopeCommands(
  workflows: PluginWorkflows,
  plugin: ValidDiscoveredPlugin,
  projectKey: string
) {
  const db = new WorkstreamsDb(':memory:')
  const lifecycle = new WorkstreamLifecycle(db, {})
  const coordination = new WorkstreamCoordination(db, {})
  const decisions = new WorkstreamDecisions(db, {})
  const invokeCommand: PluginWorkerHandle['invokeCommand'] = async (
    name,
    input,
    caller,
    _dependency,
    hostScope
  ) => {
    expect(caller?.projectKeys).toEqual([projectKey])
    const consumer = caller!.subject
    const host = workflows.bind(plugin, hostScope)
    const provider = new WorkstreamsScopeProvider(db, lifecycle, coordination, decisions, {
      sessions: {
        launch: async (params) => sessionLaunchResult.parse(await host('sessions.launch', params)),
        stop: vi.fn(),
        inspect: vi.fn(),
        setTitle: vi.fn(),
        startChat: vi.fn(),
        readChat: vi.fn(),
        readReply: vi.fn(),
        continueChat: vi.fn(),
        accessSupport: vi.fn(),
        agents: vi.fn(),
        list: vi.fn(),
        send: vi.fn(),
        receipt: vi.fn(),
        draftLoop: vi.fn(),
        loopStart: vi.fn()
      },
      executionLeases: {
        acquire: async (params) =>
          executionLeaseAcquireResult.parse(await host('executionLeases.acquire', params)),
        release: async (params) =>
          executionLeaseReleaseResult.parse(await host('executionLeases.release', params)),
        status: async (params) =>
          executionLeaseStatusResult.parse(await host('executionLeases.status', params)),
        update: async (params) =>
          executionLeaseUpdateResult.parse(await host('executionLeases.update', params))
      }
    })
    switch (name.replace(/^provide\./, '')) {
      case 'scope.get':
        return provider.get(projectKey, input)
      case 'scope.acquire':
        return provider.acquire(projectKey, consumer, input)
      case 'scope.renew':
        return provider.renew(projectKey, consumer, input)
      case 'scope.release':
        return provider.release(projectKey, input)
      case 'scope.startWorker':
        return provider.startWorker(projectKey, input)
      case 'scope.report':
        return provider.report(projectKey, input)
      case 'scope.requestDecision':
        return provider.requestDecision(projectKey, input)
      case 'scope.changes':
        return provider.changes(projectKey, input)
      default:
        throw new Error(`Unknown scope command: ${name}`)
    }
  }
  return { lifecycle, invokeCommand, close: () => db.close() }
}
