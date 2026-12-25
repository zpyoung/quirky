import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DefinitionLibrary } from '../../../plugins/pipelines/src/library/definition-library'
import type { PipelineDefinition } from '../../../plugins/pipelines/src/domain/pipeline-schema'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import type { PluginName, PluginRecoveryHost } from './plugin-recovery-host'
import { createPipeline, PIPELINE, type WorkTarget } from './plugin-work-routes'
import { PLUGINS } from './plugin-worker-bundles'
import { recordObservation, type QualificationObservation } from './recovery-observation'
import { countQualification, countWork } from './work-counters'

/** The reviewed start as the Issues picker drives it, through `panel.action` on the desktop. */

const ok = <T extends z.ZodType>(value: T) => z.object({ ok: z.literal(true), value })
export const issue = z.looseObject({ uid: z.string(), id: z.string(), revision: z.number() })
export type FiledIssue = z.infer<typeof issue>
const listed = z.object({ id: z.string(), revision: z.number(), digest: z.string() })
export type ListedPipeline = z.infer<typeof listed>
export const intent = z.looseObject({
  status: z.string(),
  digest: z.string().optional(),
  reason: z.string().optional(),
  request: z.looseObject({ prompt: z.string().optional() }).optional()
})

export function issues(
  host: PluginRecoveryHost,
  target: WorkTarget,
  name: string,
  input: Record<string, unknown> = {}
) {
  const projectKey = target.projectKey
  return host.invoke('issues', 'panel.action', { projectKey, name, input })
}

export async function fileIssue(
  host: PluginRecoveryHost,
  target: WorkTarget,
  change: { title?: string; description?: string } = {}
) {
  const created = await host.invoke('issues', 'create', {
    target: { project: target.projectKey },
    kind: 'bug',
    status: 'todo',
    title: 'Selection lost after reconnect',
    ...change
  })
  return ok(z.looseObject({ issue })).parse(created).value.issue
}

export async function readIssue(host: PluginRecoveryHost, target: WorkTarget, id: string) {
  const shown = await issues(host, target, 'show', { id })
  const linkedWork = z.array(z.looseObject({ kind: z.string() }))
  return ok(z.looseObject({ issue: z.looseObject({ status: z.string(), linkedWork }) })).parse(
    shown
  ).value.issue
}

/** Writes one published row, counted from stored records and the routes the host saw. */
export async function publishRow(
  host: PluginRecoveryHost,
  target: WorkTarget,
  scenario: string,
  filedId: string,
  build?: QualificationObservation['build']
): Promise<QualificationObservation> {
  const started = host.requests.findLast(
    ({ consumer, route }) =>
      consumer === 'quirky.issues' && route.startsWith('quirky.pipelines runs.start@')
  )
  const shown = await readIssue(host, target, filedId)
  const row: QualificationObservation = {
    request: 'reviewed issue pipeline',
    owner: target.name,
    scenario,
    startRoute: started?.route ?? null,
    ...(build ? { build } : {}),
    counts: {
      ...countWork(host, target.projectKey),
      ...countQualification(host, target.projectKey, shown)
    }
  }
  recordObservation(row)
  return row
}

/** Starts the picker would still offer to check or finish. */
export async function pendingIssueStarts(host: PluginRecoveryHost, target: WorkTarget) {
  const page = await issues(host, target, 'start.pending')
  return ok(z.looseObject({ records: z.array(intent) })).parse(page).value.records
}

export async function pipeline(host: PluginRecoveryHost, target: WorkTarget) {
  const page = await issues(host, target, 'pipeline.list')
  const found = ok(z.looseObject({ items: z.array(listed.loose()) }))
    .parse(page)
    .value.items.find((item) => item.id === PIPELINE)!
  return listed.parse(found)
}

type StartChange = {
  operationId?: string
  definition?: ListedPipeline
  provider?: 'quirky.pipelines' | 'quirky.workstreams'
}

export async function plan(
  host: PluginRecoveryHost,
  target: WorkTarget,
  filed: FiledIssue,
  change: StartChange = {}
) {
  const provider = change.provider ?? 'quirky.pipelines'
  return issues(host, target, 'start.plan', {
    uid: filed.uid,
    revision: filed.revision,
    operationId: change.operationId ?? 'start-1',
    workspace: target.workspaceId,
    provider,
    ...(provider === 'quirky.pipelines'
      ? { definition: change.definition ?? (await pipeline(host, target)) }
      : {})
  })
}

/** Files an issue and reviews its start; `approve` is also what Check outcome sends. */
export async function reviewStart(
  host: PluginRecoveryHost,
  target: WorkTarget,
  filed: FiledIssue,
  change: StartChange = {}
) {
  const review = ok(intent).parse(await plan(host, target, filed, change)).value
  const approve = async () =>
    ok(intent).parse(await issues(host, target, 'start.approve', { digest: review.digest })).value
  return { filed, approve, prompt: review.request?.prompt ?? '' }
}

export async function reviewed(host: PluginRecoveryHost, target: WorkTarget) {
  await createPipeline(host, target.projectKey)
  return reviewStart(host, target, await fileIssue(host, target))
}

export function changeDefinition(
  host: PluginRecoveryHost,
  target: WorkTarget,
  change: (definition: PipelineDefinition) => void
): void {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    const library = new DefinitionLibrary(db)
    const current = library.get(target.projectKey, PIPELINE)!
    const next = structuredClone(current.definition!)
    change(next)
    library.saveDefinition(target.projectKey, {
      definition: next,
      expectedRevision: current.revision,
      actor: 'owner'
    })
  } finally {
    db.db.close()
  }
}

/** A first stage the owner approves or a required command checks, then an owner-approved delivery. */
export async function createTwoStagePipeline(
  host: PluginRecoveryHost,
  target: WorkTarget,
  first: 'approval' | 'command' = 'command'
): Promise<void> {
  await createPipeline(host, target.projectKey)
  changeDefinition(host, target, (definition) => {
    const work = definition.stages[0]!
    definition.stages = [
      {
        ...work,
        id: 'verify',
        name: 'Verify',
        required: true,
        gate:
          first === 'approval'
            ? { kind: 'approval' }
            : {
                kind: 'evidence',
                check: 'tests-pass',
                command: 'pnpm test',
                timeoutSeconds: 600,
                attempts: 3
              }
      },
      { ...work, id: 'deliver', name: 'Deliver' }
    ]
  })
}

const PICKER_ROUTES = [
  ['pipelines', 'definitions.list', 1],
  ['pipelines', 'runs.start', 2],
  ['pipelines', 'operations.get', 2],
  ['pipelines', 'runs.preflight', 1],
  ['workstreams', 'work.create', 1]
] as const satisfies readonly (readonly [PluginName, string, number])[]

const availability = z.looseObject({ available: z.boolean(), reason: z.string().optional() })

/** What a published result was measured on. Names, versions and hashes only. */
export async function qualificationBuild(
  host: PluginRecoveryHost,
  target: WorkTarget
): Promise<NonNullable<QualificationObservation['build']>> {
  const routes: Record<string, string> = {}
  for (const [plugin, name, version] of PICKER_ROUTES) {
    const answer = availability.parse(
      await host.available('issues', {
        pluginKey: `quirky.${plugin}`,
        name,
        version,
        projectKey: target.projectKey
      })
    )
    routes[`quirky.${plugin} ${name}@${version}`] = answer.available
      ? 'available'
      : (answer.reason ?? 'unavailable')
  }
  return {
    // on a pull request the checkout is the merge commit, so the head is published beside it
    headSha: process.env.QUIRKY_PR_HEAD_SHA || null,
    checkedOutSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    plugins: Object.fromEntries(
      PLUGINS.map((name) => [
        `quirky.${name}`,
        {
          version: host.plugin(name).manifest.version,
          workerSha256: createHash('sha256')
            .update(readFileSync(join(host.profile, 'plugins', name, 'worker.mjs')))
            .digest('hex')
        }
      ])
    ),
    routes
  }
}
