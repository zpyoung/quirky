import { z } from 'zod'
import { digestSchema } from '../content-digest'
import {
  flowInput,
  type Citation,
  type Contract,
  type FlowLimit,
  type FlowResult,
  type FlowSite,
  type FlowStart,
  type FlowStep
} from '../flow/flow-contract'
import { answerFlow } from '../flow-provider'
import { handlersOf, type HandlerChoice } from '../flow/handler-choices'
import { explorerCommand, projectKey, requestId, withGeneration } from './explorer-scope'

const MAX_STEPS = 400

const { start, cursor } = flowInput.shape
const question = { projectKey, requestId: requestId.optional(), generationId: digestSchema, start }

/** What the index says about the code at one end of a step, and where a path can go on from there. */
export type PathStep = {
  id: string
  kind: FlowStep['kind']
  status: FlowStep['status']
  reason: string | null
  /** The code this step leads to: who uses it on the way up, and what it reaches on the way down. */
  site: FlowSite | null
  /** What a target without a place in the index is called. */
  target: string | null
  via: Contract | null
  effects: { kind: string; name: string }[]
  candidates: { path: string; symbol: string | null }[]
  citations: Citation[]
  /** Null at the end of a path. `cycle` and `boundary` say why, when the index knows. */
  next: FlowStart | null
  stop: string | null
}

function nextOf(site: FlowSite | null | undefined): FlowStart | null {
  return site && site.symbol !== null ? { path: site.path, symbol: site.symbol } : null
}

function stepOf(step: FlowStep): PathStep {
  const site = step.direction === 'upstream' ? step.from : step.to
  // Depth ends every question here after one step, and the next one goes on from there.
  const stop = step.stop === 'depth' || step.stop === 'seen' ? null : (step.stop ?? null)
  return {
    id: step.id,
    kind: step.kind,
    status: step.status,
    reason: step.reason ?? null,
    site,
    target: step.target ?? null,
    via: step.via ?? null,
    effects: (step.effects ?? []).map(({ kind, name }) => ({ kind, name })),
    candidates: step.candidates ?? [],
    citations: step.citations,
    next: stop === null ? nextOf(site) : null,
    stop
  }
}

/** Every place that can answer a contract. A path only starts at the one that was chosen. */
export const listHandlers = explorerCommand(
  z.strictObject(question),
  withGeneration(({ input, index, budget }, found) => {
    const { handlers, limits } = handlersOf(input.start, found, { store: index.store, budget })
    const choices = handlers.map((handler: HandlerChoice) => ({
      ...handler,
      next: nextOf(handler.site)
    }))
    return { status: 'ok', handlers: choices, limits }
  })
)

function limitsOf({ limits, total }: FlowResult): FlowLimit[] {
  // Who starts a trace has a share of its own, and filling that leaves nothing out below it.
  return limits.filter((limit) => limit !== 'depth' && (limit !== 'nodes' || total >= MAX_STEPS))
}

/** One page of the steps right above or below one place. Nothing further is followed. */
export const listSteps = explorerCommand(
  z.strictObject({ ...question, direction: z.enum(['used_by', 'leads_to']), cursor }),
  async ({ context, input, index, budget }) => {
    const down = input.direction === 'leads_to'
    const operation = down ? 'trace_flow' : 'change_impact'
    const wanted = down ? 'downstream' : 'upstream'
    let from = input.cursor
    for (;;) {
      const answer = await answerFlow(
        operation,
        context,
        { ...index, budget },
        {
          index: { generationId: input.generationId },
          start: input.start,
          requireCurrent: false,
          depth: 1,
          nodes: MAX_STEPS,
          cursor: from
        }
      )
      if (answer.status === 'stale' || answer.status === 'unavailable') {
        return { status: answer.status, reason: answer.reason ?? null }
      }
      const steps = answer.steps.filter(({ direction }) => direction === wanted).map(stepOf)
      // A page can hold nothing but the other direction, which nobody asked about.
      if (steps.length > 0 || answer.cursor === null) {
        const { dynamicCalls } = answer.omitted
        return {
          status: 'ok',
          reason: answer.reason ?? null,
          steps,
          cursor: answer.cursor,
          limits: limitsOf(answer),
          dynamicCalls: down ? dynamicCalls : 0
        }
      }
      from = answer.cursor
    }
  }
)
