import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { FakeWorkstreamsProvider } from './contracts/fake-workstreams-provider'
import plugin from './worker'

const manifest = JSON.parse(readFileSync(new URL('../quirky-plugin.json', import.meta.url), 'utf8'))
const projectKey = 'folder:design'
const cleanups: (() => void)[] = []
afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function startedRun(answer: () => Promise<unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'pipelines-behavior-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const scopes = new FakeWorkstreamsProvider()
  scopes.seedScope({
    scopeId: 'ws-1',
    projectKey,
    members: [
      {
        memberKey: 'design',
        workspaceId: 'folder:design',
        hostId: 'local',
        repoId: null,
        label: 'Design',
        kind: 'folder',
        ownership: 'attached',
        remote: false
      }
    ]
  })
  // SAFETY: this partial test context supplies every port that the tools below use.
  const context = {
    invocation: { kind: 'local-cli', subject: 'reviewer', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: dir, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        detached: [],
        projects: [],
        folders: [{ id: 'design', name: 'Design', projectGroupId: null }],
        repos: [],
        groups: [],
        worktrees: []
      })
    },
    requests: {
      send: async (request: { pluginKey: string; name: string; input: unknown }) =>
        request.pluginKey === 'quirky.code-intelligence'
          ? answer()
          : { available: true, result: scopes.handle(projectKey, request.name, request.input) }
    },
    executionSnapshots: { readState: async () => ({ state: 'folder', activeSessions: 0 }) }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((command: { id: string }) => command.id),
    ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler),
    ...manifest.contributes.liveResources.map((resource: { handler: string }) => resource.handler)
  ])
  const call = async (name: string, input: Record<string, unknown>) => {
    const { ok, value } = Object(
      await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input })
    )
    expect(ok).toBe(true)
    return value
  }
  await call('definitions_create', { id: 'design', starter: 'blank' })
  const { runId } = await call('runs_apply', {
    operationId: 'apply',
    scopeId: 'ws-1',
    pipelineId: 'design'
  })
  return { call, runId }
}

const answered = {
  status: 'ok',
  text: 'compare_behavior: 1 of 1 changes.\nguard_inverted: a.ts save',
  citations: [{ id: 'one' }],
  shown: 1,
  total: 1,
  cursor: null
}

it.each([
  { answer: async () => ({ available: true, result: answered }), expected: { status: 'ok' } },
  {
    answer: async () => ({ available: false, reason: 'not_enabled' }),
    expected: { status: 'unavailable', reason: 'not_enabled' }
  },
  {
    answer: async () => {
      throw new Error('scope_denied')
    },
    expected: { status: 'unavailable', reason: 'not_granted' }
  }
])('leaves the run and its gate as they were: $expected', async ({ answer, expected }) => {
  const { call, runId } = await startedRun(answer)
  const before = await call('runs_get', { runId })
  expect(await call('stage_behavior', { runId, baseline: 'a'.repeat(32) })).toMatchObject(expected)
  expect(await call('stage_behavior', { runId, baseline: 'a'.repeat(40) })).toMatchObject({
    reason: 'no_baseline'
  })
  expect(await call('runs_get', { runId })).toEqual({
    ...before,
    // When it was read, not part of the run.
    recovery: { ...before.recovery, asOf: expect.any(String) }
  })
  expect(await call('stage_advance', { runId, stageId: 'work' })).toMatchObject({
    outcome: 'needs-approval'
  })
})
