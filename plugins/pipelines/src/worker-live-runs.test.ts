import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { FakeWorkstreamsProvider } from './contracts/fake-workstreams-provider'
import { liveStageKey } from './history/live-run-records'
import { PROJECT, recordedRuns, RUN, usageSample } from './history/recorded-run-fixture'
import plugin from './worker'

const manifest = JSON.parse(readFileSync(new URL('../quirky-plugin.json', import.meta.url), 'utf8'))
const cleanups: (() => void)[] = []
afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'pipelines-live-'))
  const recorded = recordedRuns({ directory })
  cleanups.push(() => {
    recorded.store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const scopes = new FakeWorkstreamsProvider()
  const signals: object[] = []
  const usage = { items: [usageSample('1000', 1)] }
  // SAFETY: this partial context supplies every port that the job and the live reads use.
  const contextFor = (invocation: Context['invocation']) =>
    ({
      invocation,
      profile: { directory: async () => ({ path: directory, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          detached: [],
          projects: [],
          folders: [],
          repos: [],
          groups: [],
          worktrees: []
        })
      },
      requests: {
        send: async (req: { projectKey: string; name: string; input: unknown }) => ({
          available: true,
          result: scopes.handle(req.projectKey, req.name, req.input)
        })
      },
      executionSnapshots: {},
      jobs: { checkpoint: async () => ({}) },
      agentUsage: {
        changes: async ({ cursor }: { cursor?: string }) => {
          if (cursor && !usage.items.some((item) => item.cursor === cursor)) {
            throw new Error('cursor_expired')
          }
          return { items: usage.items, cursor: null }
        }
      },
      liveResources: { changed: async (signal: object) => void signals.push(signal) }
    }) as unknown as Context
  const { commands, provides, liveResources } = manifest.contributes
  const invoke = await preparePlugin(plugin, [
    ...commands.map((command: { id: string }) => command.id),
    ...provides.map((provider: { handler: string }) => provider.handler),
    ...liveResources.map((resource: { handler: string }) => resource.handler)
  ])
  const job = contextFor({ kind: 'job', subject: 'job-1', projectKeys: [PROJECT] })
  return {
    signals,
    usage,
    contextFor,
    invoke,
    tick: () => invoke('job.tick', job, { lease: { jobId: 'job-1', token: 'token' } })
  }
}

it('reports a cost found in the background to cost readers only, and answers it next', async () => {
  const { signals, usage, contextFor, invoke, tick } = await setup()
  await tick()
  usage.items = [usageSample('4500', 2)]
  signals.length = 0
  await tick()
  expect(signals).toEqual([
    { projectKey: PROJECT, type: 'run', key: RUN },
    { projectKey: PROJECT, type: 'run-cost', key: RUN },
    { projectKey: PROJECT, type: 'run-stage', key: liveStageKey(RUN, 0) }
  ])

  const reader = contextFor({ kind: 'plugin', subject: 'lab.run-history', projectKeys: [PROJECT] })
  const request = { type: 'run', key: RUN, schema: 1, since: null }
  expect(await invoke('live.run', reader, request)).toMatchObject({
    kind: 'snapshot',
    records: [{ id: 'run', value: { cost: { micros: '4500' } } }, {}, {}]
  })
  await expect(invoke('live.run-status', reader, request)).rejects.toThrow(
    'invalid_resource_request'
  )
})

it('reads new usage at once after the host dropped the sample it stopped at', async () => {
  const { usage, contextFor, invoke, tick } = await setup()
  await tick()
  usage.items = [usageSample('7000', 1, { sampleId: 'usage_2', cursor: 'usage_2' })]
  const caller = contextFor({ kind: 'plugin', subject: 'quirky.issues', projectKeys: [PROJECT] })
  expect(await invoke('provide.runs.get', caller, { runId: RUN })).toMatchObject({
    run: { cost: { micros: '7000' } }
  })
})

it.each([
  { kind: 'plugin' as const, subject: 'lab.run-history', projectKeys: ['project:p2'] },
  { kind: 'plugin' as const, subject: 'lab.run-history', projectKeys: [PROJECT, 'project:p2'] },
  { kind: 'desktop' as const, subject: 'owner', projectKeys: [PROJECT] }
])('refuses a read that the host did not scope to one approved project: %o', async (caller) => {
  const { contextFor, invoke } = await setup()
  const request = { type: 'run', key: RUN, schema: 1, since: null }
  await expect(invoke('live.run', contextFor(caller), request)).rejects.toThrow('scope_denied')
})

it('keeps host paths out of a run that a paired device reads', async () => {
  const { contextFor, invoke } = await setup()
  const reads = {
    'panel.read': { view: 'run-detail', runId: RUN },
    'tools.dispatch': { method: 'call', name: 'runs_get', input: { runId: RUN } }
  }
  for (const [command, input] of Object.entries(reads)) {
    const read = async (kind: 'desktop' | 'paired-device') => {
      const context = contextFor({ kind, subject: 'reader', projectKeys: [PROJECT] })
      return JSON.stringify(await invoke(command, context, { projectKey: PROJECT, ...input }))
    }
    expect(await read('desktop')).toContain('/srv/private/checkout')
    const paired = await read('paired-device')
    expect(paired).toContain('[redacted-path]')
    expect(paired).not.toContain('/srv/')
  }
})
