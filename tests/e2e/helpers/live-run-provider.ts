import { cp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { buildPlugin, createPlugin } from '../../../src/cli/plugin-build'
import { folder, project } from './project-resources-profile'
import { pilotVersion } from './run-history-pilot'

const CONSUMER = 'lab.run-history'
const SAVED_TYPES = ['run', 'run-status', 'run-cost', 'run-verification', 'recent-runs']
const LIVE_TYPES = [...SAVED_TYPES, 'run-delivery']
/** The shipped derivation, which reads nothing but what the host hands it. */
const DERIVATION = [
  'contracts/pipelines-exports-v1.ts',
  'history/run-delivery-sources.ts',
  'history/run-delivery.ts'
]
const shippedManifest = z.object({
  contributes: z.looseObject({ liveResources: z.array(z.looseObject({ type: z.string() })) })
})

/** One run per project, whose cost only a command can change, as a delayed adjustment does. */
const workerSource = (isLive: boolean) => `
import {definePlugin} from '@quirky/plugin-sdk'
import {readDerivationRequest, readResourceRequest} from '@quirky/plugin-sdk/live-resources'
${isLive ? `import {deriveRunDelivery} from './history/run-delivery'` : ''}

const SAVED_TYPES = ${JSON.stringify(SAVED_TYPES)}
const runs = new Map([
  ['folder:alpha-history', 'alpha', '1200000'],
  ['folder:beta-history', 'beta', '7300000'],
  ['project:repo:demo-project', 'demo', '2300000'],
  ['${project}', 'release', '3300000'],
  ['${folder}', 'desk', '4300000']
].map(([key, name, micros]) => [key, {runId: 'run_' + name, finished: false, micros, revision: 1}]))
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
function recordsOf(type, run) {
  if (type === 'run-cost') {
    const cost = costOf(run)
    return [{id: 'cost', value: {runId: run.runId, cost, stages: [{stageId: 'build', cost}]}}]
  }
  if (type === 'run-verification') {
    const check = {
      memberId: 'member', hostId: 'local', outcome: 'verified', attempt: 2, round: 1,
      digest: 'c0ffee12'.repeat(5), at: FINISHED
    }
    return [{id: 'stage.0', value: {
      stageId: 'build', ordinal: 0, check: 'tests-pass', testsBaseline: false,
      passedBy: run.finished ? 'gate' : null, hasNewerWork: !run.finished,
      checks: run.finished ? [check] : []
    }}]
  }
  if (type === 'recent-runs') {
    const {runId, pipelineName, oneOff, status, startedAt, updatedAt, finishedAt} = summary(run)
    return [{id: 'recent.0', value: {
      runId, pipelineName, oneOff, status, startedAt, updatedAt, finishedAt,
      stageName: run.finished ? null : 'Build', pendingDecision: null,
      progress: {done: run.finished ? 1 : 0, total: 1}
    }}]
  }
  const totals = {gates: 1, checks: 0, sessions: 1, decisions: 0}
  const records = [
    {id: 'run', value: {...summary(run), lastEventId: null}},
    {id: 'stage.0', value: {...stage(run), ordinal: 0, pendingDecision: null, totals}}
  ]
  return type === 'run'
    ? records
    : records.map(({id, value: {cost: _cost, ...value}}) => ({id, value}))
}
function live(run, {type, schema, since}) {
  const records = recordsOf(type, run)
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
    ${
      isLive
        ? `for (const type of SAVED_TYPES) {
      registry.command('live.' + type, (ctx, input) => live(runOf(ctx), readResourceRequest(input)))
    }
    registry.command('live.run-delivery', (_ctx, input) => deriveRunDelivery(readDerivationRequest(input)))`
        : ''
    }
    registry.command('adjust', async (ctx, {projectKey, finished, micros}) => {
      const run = runs.get(projectKey)
      Object.assign(run, {finished: finished ?? run.finished, micros: micros ?? run.micros})
      run.revision += 1
      ${
        isLive
          ? `for (const type of SAVED_TYPES) {
        const key = type === 'recent-runs' ? 'recent' : run.runId
        await ctx.liveResources.changed({projectKey, type, key})
      }`
          : ''
      }
      return run.revision
    })
  }
})
`

/** Releases the linked provider again, without Run History's right to `type`. */
export async function withholdLiveType(root: string, type: string): Promise<void> {
  const path = join(root, 'quirky-plugin.json')
  const text = await readFile(path, 'utf8')
  const manifest: unknown = JSON.parse(text)
  const { contributes } = shippedManifest.parse(manifest)
  await writeFile(
    path,
    JSON.stringify({
      ...z.looseObject({}).parse(manifest),
      contributes: {
        ...contributes,
        liveResources: contributes.liveResources.map((resource) =>
          resource.type === type ? { ...resource, consumers: ['lab.nobody'] } : resource
        )
      }
    })
  )
  await buildPlugin(root, pilotVersion)
}

/** Stands in for Pipelines, with or without live runs. The declarations and derivation are shipped. */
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
              liveResources: shipped.contributes.liveResources.filter(({ type }) =>
                LIVE_TYPES.includes(type)
              )
            }
          : {})
      }
    })
  )
  if (isLive) {
    // Copied, because a release may only bundle files that are inside the plugin.
    await cp(await realpath(resolve('node_modules/zod')), join(modules, 'zod'), { recursive: true })
    for (const file of DERIVATION) {
      await mkdir(dirname(join(root, 'src', file)), { recursive: true })
      await cp(resolve('plugins/pipelines/src', file), join(root, 'src', file))
    }
  }
  await writeFile(join(root, 'src', 'worker.ts'), workerSource(isLive))
  await buildPlugin(root, pilotVersion)
  return root
}
