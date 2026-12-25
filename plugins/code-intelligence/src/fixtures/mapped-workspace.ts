import type { Invocation } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { approvedObjective } from './approved-undo-turn'
import { explorerCaller } from './explorer-caller'
import { indexedWorkspace } from './indexed-workspace'
import { LOOP_SESSION, LOOP_WORKSPACE } from './interrupted-loop-workspace'
import type { SourceHostOptions } from './source-host'
import { UNDO_WORKSPACE } from './undo-turn-workspace'

const link = z.looseObject({
  linkId: z.string(),
  mappingId: z.string(),
  revision: z.number(),
  status: z.string(),
  reason: z.string().optional(),
  notices: z.array(z.string()),
  expects: z.looseObject({ environments: z.array(z.string()) }).nullable(),
  alternatives: z.array(
    z.looseObject({
      path: z.string().nullable(),
      symbol: z.string().nullable(),
      now: z.looseObject({ path: z.string(), symbol: z.string() }).nullable()
    })
  )
})
export const row = z.looseObject({
  id: z.string(),
  is: z.enum(['obligation', 'orphan']),
  requirementId: z.string(),
  scenarioId: z.string().nullable(),
  status: z.string(),
  reason: z.string().optional(),
  links: z.array(link)
})
const traced = z.looseObject({
  status: z.literal('ok'),
  obligations: z.array(row),
  cursor: z.string().nullable()
})
const changed = z.looseObject({ status: z.literal('ok'), link })
const value = z.object({ ok: z.literal(true), value: z.looseObject({ status: z.string() }) })
const steps = z.object({
  steps: z.array(
    z.object({
      id: z.string(),
      direction: z.string(),
      to: z.object({ symbol: z.string().nullable() }).nullable()
    })
  )
})

export type Link = z.output<typeof link>

export const says = ({ status, reason }: { status: string; reason?: string | undefined }) =>
  reason === undefined ? status : `${status}: ${reason}`

/** A workspace whose objective was approved, with an agent that suggests and a person who decides. */
export function mappedWorkspace({
  scope = 'undo-turn',
  files = scope === 'undo-turn' ? UNDO_WORKSPACE : LOOP_WORKSPACE,
  ...options
}: SourceHostOptions & {
  files?: Record<string, string>
  scope?: Parameters<typeof approvedObjective>[0]
} = {}) {
  const approval = approvedObjective(scope)
  const { approvedRequirements, objectiveId } = approval
  const workspace = indexedWorkspace(files, undefined, { ...options, approvedRequirements })
  const { host, call, refresh } = workspace
  const { workspaceId } = host
  approval.state.workspaceId = workspaceId
  let generationId = ''
  const tool = async (name: string, input: Record<string, unknown>) =>
    value.parse(await call(name, input)).value
  const panel = (kind: Invocation['kind'] = 'desktop') => explorerCaller(workspace, kind)

  const index = async () => (generationId = await refresh())
  const proposal = (target: object | object[], obligation: object) => ({
    workspaceId,
    generationId,
    objectiveId,
    approvalRevision: approval.state.revision,
    targets: [target].flat(),
    rationale: 'It writes the earlier contents back.',
    confidence: 'high',
    ...obligation
  })
  const propose = (target: object | object[], obligation: object) =>
    tool('propose_mapping', proposal(target, obligation))
  const confirm = (
    { mappingId, revision }: Pick<Link, 'mappingId' | 'revision'>,
    input: object = {}
  ) =>
    panel().ask('explorer.mapping', {
      change: { action: 'confirm', mappingId, revision, generationId, ...input }
    })
  const reject = ({ mappingId, revision }: Pick<Link, 'mappingId' | 'revision'>, reason: string) =>
    panel().ask('explorer.mapping', { change: { action: 'reject', mappingId, revision, reason } })
  const trace = (of?: object, input: object = {}) =>
    tool('trace_requirements', { workspaceId, ...(of ? { of } : {}), ...input })
  const rows = async () => traced.parse(await trace({ objectiveId })).obligations

  return {
    ...workspace,
    approval,
    tool,
    panel,
    index,
    proposal,
    propose,
    confirm,
    reject,
    trace,
    rows,
    /** Suggests a link and lets a person confirm it. */
    async link(target: object, obligation: object): Promise<Link> {
      const proposed = changed.parse(await propose(target, obligation))
      return changed.parse(await confirm(proposed.link)).link
    },
    /** What each scenario, or requirement without one, says now. */
    async standing(): Promise<Record<string, string>> {
      return Object.fromEntries(
        (await rows()).map((one) => [one.scenarioId ?? one.requirementId, says(one)])
      )
    },
    async linksOf(scenarioId: string): Promise<Link[]> {
      return (await rows()).find((one) => one.scenarioId === scenarioId)?.links ?? []
    },
    /** The step of a flow that leads to a symbol. */
    async stepTo(
      start: object,
      symbol: string
    ): Promise<{ kind: 'step'; start: object; stepId: string }> {
      const flow = steps.parse(await tool('trace_flow', { index: { generationId }, start }))
      const step = flow.steps.find(
        ({ direction, to }) => direction !== 'upstream' && to?.symbol === symbol
      )
      return { kind: 'step', start, stepId: step?.id ?? '' }
    },
    changedLink: (answer: unknown): Link => changed.parse(answer).link
  }
}

export const UNDO_FILE = { path: 'src/main/undo/undo-turn.ts', symbol: 'undoFile' } as const
/** Lines inside `undoFile`. */
export const UNDO_LINES = { kind: 'range', path: UNDO_FILE.path, lines: { start: 5, end: 8 } }
export const UNDO_TEST = {
  kind: 'test',
  path: 'src/main/undo/undo-turn.test.ts',
  suites: ['undo'],
  title: 'undoes one file'
}
/** The function that a rule for recorded runs is about. */
export const SEND_PROMPT = { kind: 'range', path: LOOP_SESSION, symbol: 'sendAgentPrompt' }
export const PROMPT_ONCE = { requirementId: 'R1', scenarioId: 'SC-1' }
export const ONE_FILE = { requirementId: 'R3', scenarioId: 'SC-2' }
export const LATER_EDIT = { requirementId: 'R4', scenarioId: 'SC-3' }
