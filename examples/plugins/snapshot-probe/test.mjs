import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

test('snapshot-probe inspects state, runs isolated checks and aggregates usage', async () => {
  const invoke = await preparePlugin(plugin, ['probe.inspect', 'probe.run', 'probe.usage'])
  const ctx = {
    executionSnapshots: {
      async readState() {
        return {
          state: 'git',
          headOid: 'a'.repeat(40),
          dirty: false,
          dirtyPaths: [],
          branch: 'main',
          activeSessions: 0
        }
      },
      async run() {
        return {
          status: 'completed',
          exitCode: 0,
          timedOut: false,
          stdout: 'ok\n',
          stderr: '',
          headBefore: 'a'.repeat(40),
          headAfter: 'a'.repeat(40),
          sourceChanged: false,
          durationMs: 42
        }
      }
    },
    agentUsage: {
      async changes() {
        return {
          items: [
            {
              sampleId: 's1',
              cursor: 's1',
              sessionId: 'sess-1',
              projectKey: 'project:p1',
              workspaceId: 'worktree:w1',
              agent: 'claude',
              model: null,
              revision: 1,
              capturedAt: 1000,
              micros: '1500',
              currency: 'USD',
              quality: 'reported'
            },
            {
              sampleId: 's2',
              cursor: 's2',
              sessionId: 'sess-1',
              projectKey: 'project:p1',
              workspaceId: 'worktree:w1',
              agent: 'claude',
              model: null,
              revision: 2,
              capturedAt: 2000,
              micros: '2500',
              currency: 'USD',
              quality: 'reported'
            }
          ],
          cursor: null
        }
      }
    }
  }

  const inspected = await invoke('probe.inspect', ctx, {
    projectKey: 'project:p1',
    workspaceId: 'worktree:w1'
  })
  assert.deepEqual(inspected, { ready: true, headOid: 'a'.repeat(40), dirtyCount: 0 })

  const ran = await invoke('probe.run', ctx, {
    operationId: 'op-1',
    projectKey: 'project:p1',
    workspaceId: 'worktree:w1',
    command: 'echo ok'
  })
  assert.deepEqual(ran, { ok: true, exitCode: 0, sourceChanged: false, stdout: 'ok\n' })

  const usage = await invoke('probe.usage', ctx, { projectKey: 'project:p1' })
  assert.deepEqual(usage, { count: 2, totalMicros: '4000', complete: true, cursor: null })
})
