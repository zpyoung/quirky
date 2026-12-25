import { digestOf } from '../content-digest'
import { conditionsOf } from '../behavior/change-records'
import type { NamedValues } from '../behavior/named-values'
import { siteAt } from '../flow/flow-edge'
import type { FoundFrame, FoundUnknown } from './failure-analysis'
import type {
  AffectedStep,
  FailureCitation,
  FailureFlow,
  FailureFrame,
  FailureRetry,
  FailureRisk,
  FailureUnknown,
  FaultKind
} from './failure-contract'
import type { FrameStep } from './frame-steps'
import type { FailureCite } from './step-ledger'

const MAX_CITATIONS = 6

function citation({ module, range, role }: FailureCite): FailureCitation {
  const { path, contentDigest } = module
  return { role, path, contentDigest, range }
}

function citations(cites: readonly FailureCite[]): FailureCitation[] {
  const unique = new Map(
    cites.map((one) => [[one.module.path, one.role, ...one.range].join(' '), citation(one)])
  )
  return [...unique.values()].slice(0, MAX_CITATIONS)
}

/** Writes what was found into the answer, with IDs that are equal for equal questions. */
export class FailureRecords {
  constructor(private readonly values: NamedValues) {}

  flow(first: FoundFrame, fault: FaultKind): FailureFlow {
    const { call, node, name, cite, status, flow } = first
    const { repeatKey } = call.module.facts.calls[call.at]!
    return {
      id: flow,
      failed: {
        name,
        site: siteAt(node),
        citation: citation(cite),
        status,
        ...(repeatKey === undefined ? {} : { repeatKey })
      },
      remote: fault === 'rejection' ? 'reported_failed' : 'uncertain'
    }
  }

  frame(found: FoundFrame): FailureFrame {
    const { id, flow, parent, node, scope, name, cite, via, status, outcome, own } = found
    const { handling, result, reason, recoveries } = outcome
    return {
      id,
      flow,
      parent,
      function: siteAt(node),
      scope,
      call: { name, citation: citation(cite) },
      ...(via ? { via } : {}),
      status,
      handling,
      result,
      ...(reason ? { reason } : {}),
      recoveries: recoveries.map(({ kind, ends, cites }) => ({
        kind,
        ends: [...ends.keys()],
        citations: citations(cites)
      })),
      ...conditionsOf({ conditions: own }, this.values)
    }
  }

  retries({ id: frame, retries }: FoundFrame): FailureRetry[] {
    return retries.map(({ id, form, repeats, attempts, delay, conditions, cites }) => ({
      id,
      frame,
      form,
      repeats,
      attempts,
      delay,
      ...conditionsOf({ conditions }, this.values),
      citations: citations(cites)
    }))
  }

  risks({ id: frame, risks }: FoundFrame): FailureRisk[] {
    return risks.map(({ kind, retry, evidence, cites }) => ({
      kind,
      frame,
      ...(retry === undefined ? {} : { retry }),
      ...(evidence === undefined ? {} : { evidence }),
      citations: citations(cites)
    }))
  }

  unknown({ reason, name, cite }: FoundUnknown): FailureUnknown {
    return {
      reason,
      ...(name ? { name } : {}),
      ...(cite ? { path: cite.module.path, range: cite.range } : {})
    }
  }

  step(frame: string, found: FrameStep): AffectedStep {
    const { node, step, root, through, category, reason, basis, assumptions, notes } = found
    const { module } = node
    const { compensates } = found
    const key = step.kind === 'call' ? module.facts.calls[step.at]!.repeatKey : undefined
    const place = [module.path, step.kind, step.range]
    return {
      id: digestOf([frame, root.node.module.path, root.step.range, through, place]),
      frame,
      category,
      reason,
      kind: step.kind,
      name: step.name,
      site: siteAt(node),
      through,
      citation: citation({ module, range: step.range, role: 'step' }),
      basis: citations(basis),
      ...conditionsOf(found, this.values),
      assumptions,
      notes,
      ...(compensates
        ? { compensates: { name: compensates.name, citation: citation(compensates.cite) } }
        : {}),
      ...(key === undefined ? {} : { repeatKey: key })
    }
  }
}
