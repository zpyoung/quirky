import { stringify } from 'yaml'
import { z } from 'zod'
import { pipelineDefinitionSchema } from '../../../plugins/pipelines/src/domain/pipeline-schema'
import {
  applyPipelinePatchToYaml,
  parsePipelineYaml
} from '../../../plugins/pipelines/src/domain/pipeline-yaml'
import { commandsInvokeParams } from '../../../src/shared/plugins/plugin-host-api'
import type { StoryEnvironment } from '../environment'

export const pipelineProject = 'folder:storybook-pipelines'
export const pipelineWorkspace = 'worktree:storybook-pipelines::/storybook/atlas'
export const pipelineRun = 'atlas-run-017'
export const pipelineName = 'Release readiness'

export type PipelineScreen =
  | 'library'
  | 'canvas'
  | 'invalid-definition'
  | 'launch'
  | 'launch-blocked'
  | 'loading'
  | 'history'
  | 'history-empty'
  | 'detail'
  | 'run-access-lost'
  | 'approval'
  | 'handoff'
  | 'recovery'
  | 'replay'
  | 'recheck'
  | 'settings'
  | 'paired'
  | 'empty'
  | 'load-failed'
  | 'no-access'

const projectInput = z.object({ projectKey: z.literal(pipelineProject) })
const readInput = projectInput.extend({ view: z.string(), runId: z.string().optional() })
const actionInput = projectInput.extend({ action: z.string(), payload: z.unknown() })
const workspaceInput = z.object({ workspaceId: z.enum([pipelineProject, pipelineWorkspace]) })
const launchInput = z.object({
  operationId: z.uuid(),
  pipelineId: z.literal('feature'),
  goal: z.string().trim().min(1)
})
const runInput = z.object({ runId: z.literal(pipelineRun) })
const definitionId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const definitionRevision = z.object({ expectedRevision: z.number().int().positive() })
const asOf = '2026-12-08T14:37:00.000Z'
const startedAt = '2026-12-08T14:09:00.000Z'
const initialNote = 'The build is green. Review the migration and the rollback instructions.'
const scopeId = 'release-workstream'

function definition(name: string, id: string, canvas: boolean) {
  const stages = [
    {
      id: 'prepare',
      name: 'Prepare release',
      prompt: 'Collect the release notes and run the checks.',
      gate: { kind: 'orchestrator' }
    },
    ...(canvas
      ? [
          {
            id: 'review',
            name: 'Review release',
            prompt: 'Review the migration and rollback instructions.',
            gate: { kind: 'approval' }
          }
        ]
      : [])
  ]
  const rawYaml = stringify({
    id,
    name,
    description: 'Prepare and review the Atlas release.',
    stages
  })
  const parsed = parsePipelineYaml(id, rawYaml)
  return {
    id,
    name,
    revision: 3,
    valid: parsed.issues.length === 0,
    archivedAt: null,
    rawYaml,
    ...parsed
  }
}

export function createPipelineData(environment: StoryEnvironment, screen: PipelineScreen) {
  const name =
    environment.content === 'unicode'
      ? 'Préparer la livraison · リリース'
      : environment.content === 'longNames'
        ? 'Atlas release readiness and cross-team migration review for the December maintenance window'
        : pipelineName
  const workspaceId = environment.workspace === 'folder' ? pipelineProject : pipelineWorkspace
  const feature = definition(name, 'feature', true)
  if (screen === 'invalid-definition') {
    feature.rawYaml = 'id: feature\nname: Release readiness\nstages: [\n'
    Object.assign(feature, parsePipelineYaml(feature.id, feature.rawYaml), { valid: false })
  }
  const definitionList = [feature, definition('Documentation update', 'docs', false)]
  const noAccess = screen === 'no-access'
  const paired = screen === 'paired' || environment.connection === 'remote'
  const empty = screen === 'empty' || environment.data === 'empty'
  let shouldFail =
    screen === 'load-failed' || environment.data === 'error' || environment.connection === 'offline'
  let status = ['approval', 'handoff', 'recovery'].includes(screen) ? 'running' : 'completed'
  let launched = false
  let recovered = false
  let handoffNote = initialNote
  let replay = {
    keepContent: screen === 'replay',
    retentionDays: 30,
    kept: { count: screen === 'replay' ? 2 : 0, bytes: 18_432 }
  }
  const tier = z.array(
    z.object({
      agent: z.string().min(1),
      model: z.string().optional(),
      effort: z.string().optional()
    })
  )
  const tierOverrides = z.object({ cheap: tier.optional(), strong: tier.optional() })
  let tiers =
    screen === 'settings' ? tierOverrides.parse({ cheap: [{ agent: 'codex', effort: 'low' }] }) : {}
  const run = () => ({
    runId: pipelineRun,
    pipelineId: 'feature',
    pipelineName: name,
    scopeId: 'atlas-release',
    status,
    startedAt,
    finishedAt: status === 'completed' ? asOf : null,
    oneOff: launched,
    cost: { currency: 'USD', micros: '240000', quality: 'reported' }
  })
  const recovery = () =>
    screen === 'recovery'
      ? {
          owner: { runId: pipelineRun },
          revision: recovered ? 7 : 6,
          status: 'running',
          asOf,
          omitted: 0,
          counters: {
            blockedSince: { state: 'counted', value: startedAt },
            unknownEffects: { state: 'counted', value: 0 },
            duplicateSignals: { state: 'counted', value: 0 },
            orphanedChildren: { state: 'counted', value: 0 }
          },
          taskProgress: {
            stageId: 'review',
            status: recovered ? 'open' : 'checking-gate',
            savedAt: startedAt
          },
          fileRecovery: { commits: [] },
          conversation: { state: 'not-tracked' },
          items: recovered
            ? []
            : [
                {
                  id: 'check:review:1',
                  version: 'review-check-v1',
                  cause: 'check_interrupted',
                  subject: { kind: 'stage-check', id: 'review' },
                  text: 'The review check stopped before it saved a result.',
                  since: startedAt,
                  nextWake: { kind: 'none' },
                  scope: { held: false },
                  evidence: [{ kind: 'check-result', id: null, state: 'missing' }],
                  actions: [{ action: 'retry', available: true }]
                }
              ]
        }
      : null
  const detail = () => ({
    run: run(),
    goal: 'Prepare the Atlas release for the next maintenance window.',
    cursor: null,
    stages: [
      {
        stageId: 'prepare',
        name: 'Prepare release',
        status: 'completed',
        attempts: 1,
        sessions: [],
        checks: [],
        decisions: [],
        handoffNote: initialNote
      },
      {
        stageId: 'review',
        name: 'Review release',
        status:
          status === 'running'
            ? screen === 'recovery'
              ? recovered
                ? 'open'
                : 'checking-gate'
              : 'waiting'
            : status,
        attempts: 1,
        sessions: [],
        checks: [],
        gateLabel: 'approval',
        required: true,
        previousHandoff: { stageName: 'Prepare release', note: initialNote },
        ...(status === 'completed' && { handoffNote }),
        decisions:
          screen === 'approval'
            ? [
                {
                  id: 'atlas-release-approval',
                  kind: 'stage-approval',
                  question: 'Approve the release after reviewing the rollback plan?',
                  state: 'pending'
                }
              ]
            : []
      }
    ],
    advance:
      status === 'running' && screen === 'handoff'
        ? { stageId: 'review', expectedRevision: 6 }
        : null,
    wait:
      screen === 'approval'
        ? {
            stageId: 'review',
            decisionId: 'atlas-release-approval',
            responder: 'owner',
            state: 'awaiting-owner',
            delivery: 'sent'
          }
        : null,
    rechecks:
      screen === 'recheck'
        ? [
            {
              stageId: 'prepare',
              neededBy: { stageId: 'review' },
              member: { key: 'release-tests' },
              from: 'e7f5ae2576a4',
              to: '8d8e1f1e692d',
              outcome: 'passed',
              elapsedMs: 3200,
              reasons: ['base_changed'],
              strategy: 'handoff'
            }
          ]
        : [],
    recovery: recovery()
  })
  const unsupported = () =>
    ({
      ok: false,
      code: 'unavailable',
      error: 'This action is not available in the Pipelines preview.'
    }) as const
  const ok = (result: unknown) => ({ ok: true, value: { result } }) as const

  return {
    workspaceId,
    async callPanelAction({ action, params }: { action: string; params: unknown }) {
      if (action === 'captures.available') {
        return { ok: true, value: null } as const
      }
      if (action !== 'commands.invoke') {
        return unsupported()
      }
      const command = commandsInvokeParams.parse(params)
      if (command.id === 'panel.projects') {
        z.strictObject({}).parse(command.args)
        return ok({ projects: noAccess ? [] : [{ key: pipelineProject, label: 'Atlas' }] })
      }
      if (command.id === 'panel.read') {
        const input = readInput.parse(command.args)
        switch (input.view) {
          case 'overview':
            if (screen === 'loading') {
              return new Promise<never>(() => undefined)
            }
            if (shouldFail) {
              shouldFail = false
              return {
                ok: false,
                code: 'unavailable',
                error: 'The pipeline library could not be reached. Press Refresh to retry.'
              } as const
            }
            return ok({
              definitions: empty ? [] : definitionList,
              paired,
              workstreams: { available: true },
              scopes: [{ scopeId, name: 'Atlas release workstream' }],
              runs: { runs: empty || screen === 'history-empty' ? [] : [run()], cursor: null },
              tierOverrides: tiers,
              replayContent: paired ? null : replay
            })
          case 'test-commands':
            return ok({ checks: [] })
          case 'legacy-runs':
            return ok({ runs: [], nextCursor: null, digest: null, degraded: false })
          case 'revisions':
            return ok({ revisions: [] })
          case 'run-detail':
            runInput.parse(input)
            return screen === 'run-access-lost'
              ? ({ ok: false, code: 'unavailable', error: 'scope_denied' } as const)
              : ok(detail())
          case 'run-recovery':
            runInput.parse(input)
            return ok({ recovery: recovery() })
          default:
            return unsupported()
        }
      }
      if (command.id !== 'panel.action' || paired) {
        return unsupported()
      }
      const input = actionInput.parse(command.args)
      switch (input.action) {
        case 'definition.validateImport': {
          const { id, rawYaml } = z
            .object({ id: definitionId, rawYaml: z.string() })
            .parse(input.payload)
          return ok(parsePipelineYaml(id, rawYaml))
        }
        case 'definition.previewYaml': {
          const payload = z
            .object({
              id: definitionId,
              definition: pipelineDefinitionSchema,
              rawYaml: z.string()
            })
            .parse(input.payload)
          if (payload.id !== payload.definition.id) {
            return unsupported()
          }
          return ok({ rawYaml: applyPipelinePatchToYaml(payload.rawYaml, payload.definition) })
        }
        case 'definition.saveDefinition':
        case 'definition.saveYaml': {
          const payload =
            input.action === 'definition.saveDefinition'
              ? definitionRevision
                  .extend({
                    definition: pipelineDefinitionSchema,
                    baseYaml: z.string().optional()
                  })
                  .parse(input.payload)
              : definitionRevision
                  .extend({ id: definitionId, rawYaml: z.string() })
                  .parse(input.payload)
          const id = 'definition' in payload ? payload.definition.id : payload.id
          const index = definitionList.findIndex((item) => item.id === id)
          const current = definitionList[index]
          if (!current) {
            return unsupported()
          }
          if (current.revision !== payload.expectedRevision) {
            return {
              ok: false,
              code: 'unavailable',
              error: 'revision_conflict: Reload the current definition.'
            } as const
          }
          const rawYaml =
            'definition' in payload
              ? applyPipelinePatchToYaml(payload.baseYaml ?? current.rawYaml, payload.definition)
              : payload.rawYaml
          const parsed = parsePipelineYaml(id, rawYaml)
          if (!parsed.definition || parsed.issues.length) {
            return {
              ok: false,
              code: 'unavailable',
              error: `invalid_definition: ${parsed.issues[0]?.message ?? 'No definition found.'}`
            } as const
          }
          const saved = {
            ...current,
            ...parsed,
            name: parsed.definition.name,
            rawYaml,
            revision: current.revision + 1
          }
          definitionList[index] = saved
          return ok(saved)
        }
        case 'oneOff.preflight':
          workspaceInput.parse(input.payload)
          return ok({
            workspaceKind: screen === 'launch-blocked' ? 'unavailable' : environment.workspace,
            activeRunId: null,
            pipelines: definitionList.map(({ id }) => ({ id, available: true })),
            warnings: []
          })
        case 'oneOff.start':
        case 'run.apply':
          if (input.action === 'oneOff.start') {
            launchInput.extend(workspaceInput.shape).parse(input.payload)
          } else {
            z.object({
              operationId: z.uuid(),
              pipelineId: z.literal('feature'),
              scopeId: z.literal(scopeId),
              goal: z.string().optional()
            }).parse(input.payload)
          }
          launched = input.action === 'oneOff.start'
          status = 'running'
          return ok({ status: 'started', run: run() })
        case 'run.advance': {
          if (screen !== 'handoff' || status !== 'running') {
            return unsupported()
          }
          const payload = runInput
            .extend({
              stageId: z.literal('review'),
              expectedRevision: z.literal(6),
              handoffNote: z.string().max(2000).optional()
            })
            .parse(input.payload)
          handoffNote = payload.handoffNote ?? initialNote
          status = 'completed'
          return ok({ outcome: 'applied' })
        }
        case 'run.recover':
          runInput
            .extend({
              itemId: z.literal('check:review:1'),
              version: z.literal('review-check-v1'),
              action: z.literal('retry')
            })
            .parse(input.payload)
          if (screen !== 'recovery' || recovered) {
            return unsupported()
          }
          recovered = true
          return ok({
            status: 'applied',
            checkResult: 'passed',
            text: 'The check passed. Showing the current state.',
            recovery: recovery()
          })
        case 'run.stop':
        case 'oneOff.stop':
          runInput.parse(input.payload)
          status = 'stopped'
          return ok({ status })
        case 'settings.saveTiers':
          tiers = z.object({ overrides: tierOverrides }).parse(input.payload).overrides
          return ok(tiers)
        case 'settings.changeReplayContent': {
          const payload = z
            .discriminatedUnion('change', [
              z.object({
                change: z.literal('settings'),
                keepContent: z.boolean(),
                retentionDays: z.number().int().min(1).max(365)
              }),
              z.object({ change: z.literal('delete') })
            ])
            .parse(input.payload)
          replay =
            payload.change === 'delete'
              ? { ...replay, kept: { count: 0, bytes: 0 } }
              : {
                  ...replay,
                  keepContent: payload.keepContent,
                  retentionDays: payload.retentionDays
                }
          return ok(replay)
        }
        default:
          return unsupported()
      }
    }
  }
}
