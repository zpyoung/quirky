import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { buildPlugin, createPlugin } from '../../../src/cli/plugin-build'
import { pilotVersion } from './run-history-pilot'

const CONSUMER = 'lab.run-history'
const shippedManifest = z.object({
  contributes: z.object({ liveResources: z.array(z.looseObject({ type: z.string() })) })
})

/** One run per project, whose cost only a command can change, as a delayed adjustment does. */
const workerSource = (isLive: boolean) => `
import {definePlugin} from '@quirky/plugin-sdk'
import {readResourceRequest} from '@quirky/plugin-sdk/live-resources'

const runs = new Map(['alpha', 'beta'].map((name) => ['folder:' + name + '-history', {
  runId: 'run_' + name, finished: false, micros: name === 'alpha' ? '1200000' : '7300000', revision: 1
}]))
const STARTED = '2026-12-14T09:00:00.000Z'
const FINISHED = '2026-12-14T10:00:00.000Z'
const costOf = ({micros}) => ({currency: 'USD', micros, quality: 'reported'})

function runOf(ctx) {
  const run = runs.get(ctx.invocation.projectKeys[0])
  if (!run) throw new Error('not_found')
  return run
}
function summary(run) {
  const {runId, finished} = run
  return {
    runId, scopeId: 'scope_' + runId, pipelineId: 'feature', pipelineName: 'Delivery of ' + runId,
    oneOff: false, status: finished ? 'completed' : 'running',
    currentStageId: finished ? null : 'build',
    definition: {kind: 'snapshot', id: 'feature', revision: 1, digest: 'a'.repeat(64)},
    revision: finished ? 2 : 1, startedAt: STARTED, updatedAt: finished ? FINISHED : STARTED,
    finishedAt: finished ? FINISHED : null, archivedAt: finished ? FINISHED : null, cost: costOf(run)
  }
}
function stage(run) {
  return {
    stageId: 'build', name: 'Build', status: run.finished ? 'passed' : 'open', attempts: 1, round: 1,
    openedAt: STARTED, finishedAt: run.finished ? FINISHED : null, cost: costOf(run)
  }
}
function detail(run) {
  const outcome = run.finished ? 'completed' : 'running'
  return {
    ...stage(run), gates: ['approval'], moreGates: false, checks: [], decisions: [],
    sessions: [{
      sessionId: 'session_' + run.runId, memberKey: null, role: 'work', attempt: 1, round: null,
      agent: 'claude', model: null, startedAt: STARTED, endedAt: run.finished ? FINISHED : null,
      outcome, cost: costOf(run)
    }]
  }
}
function live(run, {schema, since}) {
  const totals = {gates: 1, checks: 0, sessions: 1, decisions: 0}
  const records = [
    {id: 'run', value: {...summary(run), lastEventId: null}},
    {id: 'stage.0', value: {...stage(run), ordinal: 0, pendingDecision: null, totals}}
  ]
  const shared = {
    cursor: {schema, epoch: 'fixture', revision: run.revision},
    freshness: {observedAt: Date.now(), staleAt: null},
    coverage: {state: 'complete', missing: []},
    health: {state: 'healthy', reason: null}
  }
  if (!since) return {...shared, kind: 'snapshot', reset: null, records}
  const changed = since.revision < run.revision ? records : []
  return {...shared, kind: 'change', base: since.revision, changed, removed: []}
}

export default definePlugin({
  prepare(registry) {
    registry.command('provide.runs.list', (ctx) => ({
      runs: [{...summary(runOf(ctx)), coverage: 'complete'}], cursor: null, coverage: 'complete'
    }))
    registry.command('provide.runs.get', (ctx) => ({
      run: {...summary(runOf(ctx)), coverage: 'complete'}, stages: [detail(runOf(ctx))], cursor: null
    }))
    registry.command('provide.runs.changes', () => ({events: [], cursor: null}))
    ${isLive ? `registry.command('live.run', (ctx, input) => live(runOf(ctx), readResourceRequest(input)))` : ''}
    registry.command('adjust', async (ctx, {projectKey, finished, micros}) => {
      const run = runs.get(projectKey)
      Object.assign(run, {finished: finished ?? run.finished, micros: micros ?? run.micros})
      run.revision += 1
      ${isLive ? `await ctx.liveResources.changed({projectKey, type: 'run', key: run.runId})` : ''}
      return run.revision
    })
  }
})
`

/** Stands in for Pipelines, with or without live runs. Only the shipped field list is shared. */
export async function buildLiveRunProvider(base: string, isLive: boolean): Promise<string> {
  const root = await createPlugin(base, 'pipelines', 'quirky')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  const shipped = shippedManifest.parse(
    JSON.parse(await readFile(resolve('plugins/pipelines/quirky-plugin.json'), 'utf8'))
  )
  const manifest = join(root, 'quirky-plugin.json')
  await writeFile(
    manifest,
    JSON.stringify({
      ...JSON.parse(await readFile(manifest, 'utf8')),
      requires: {
        commands: 1,
        projects: 1,
        invocation: 1,
        requests: 1,
        ...(isLive ? { liveResources: 1 } : {})
      },
      capabilities: [
        { kind: 'projects:read' },
        ...(isLive ? [{ kind: 'liveResources:provide' }] : [])
      ],
      contributes: {
        commands: [{ id: 'adjust', title: 'Adjust the run' }],
        provides: ['runs.list', 'runs.get', 'runs.changes'].map((name) => ({
          name,
          version: 1,
          handler: `provide.${name}`,
          consumers: [CONSUMER]
        })),
        ...(isLive
          ? {
              liveResources: shipped.contributes.liveResources.filter(({ type }) => type === 'run')
            }
          : {})
      }
    })
  )
  await writeFile(join(root, 'src', 'worker.ts'), workerSource(isLive))
  await buildPlugin(root, pilotVersion)
  return root
}
