import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('exercises workspaces@1, sessions@1, executionLeases@1 and ownerApprovals@1', async () => {
  const invoke = await preparePlugin(plugin, ['probe.exercise'])
  const calls = []
  const result = await invoke(
    'probe.exercise',
    { projectKey: 'project:demo', workspaceId: 'wt-1', operationId: 'op1' },
    {
      workspaces: {
        inspect: async (args) => {
          calls.push(['inspect', args.workspaceId])
          return {
            exists: true,
            kind: 'git',
            reachable: true,
            branch: 'main',
            headOid: 'a'.repeat(40),
            dirty: false,
            dirtyPaths: [],
            unpushedCommits: 0,
            merged: true,
            activeSessions: 0
          }
        }
      },
      executionLeases: {
        acquire: async (args) => {
          calls.push(['acquire', args.leaseId])
          return {
            status: 'acquired',
            lease: {
              leaseId: args.leaseId,
              projectKey: args.projectKey,
              active: true,
              allowedWorkspaceIds: args.allowedWorkspaceIds,
              maxConcurrentWorkers: args.maxConcurrentWorkers,
              activeWorkers: 0,
              allowExpansion: args.allowExpansion,
              expiresAt: Date.now() + args.ttlMs
            }
          }
        },
        release: async (args) => {
          calls.push(['release', args.leaseId])
          return { released: true }
        }
      },
      sessions: {
        launch: async (args) => {
          calls.push(['launch', args.leaseId])
          return {
            status: 'started',
            sessionId: 'psess_1',
            surface: 'chat',
            agent: args.agent,
            model: null,
            startedAt: new Date().toISOString()
          }
        }
      },
      ownerApprovals: {
        submit: async (args) => {
          calls.push(['approval', args.correlationId])
          return {
            status: 'pending',
            approvalId: 'oa_1',
            correlationId: args.correlationId
          }
        }
      }
    }
  )
  assert.equal(result.ok, true)
  assert.deepEqual(calls, [
    ['inspect', 'wt-1'],
    ['acquire', 'lease-op1'],
    ['launch', 'lease-op1'],
    ['approval', 'corr-op1'],
    ['release', 'lease-op1']
  ])
})
