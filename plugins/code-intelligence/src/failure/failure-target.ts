import type { SourceRange } from '../extraction/module-facts'
import type { Contract } from '../flow/flow-contract'
import { entriesOf, type StartParts } from '../flow/flow-start'
import type { FlowNode, IndexedModules } from '../flow/indexed-modules'
import { arrivalAt, arrivalOf } from './failure-arrival'
import type { FailureSite } from './failure-analysis'
import type { FailureInput } from './failure-contract'
import type { CallEdge, FlowReach } from './flow-reach'
import type { CallNature } from './call-nature'

type Target = FailureInput['target']
type Sites = {
  sites: FailureSite[]
  /** Set when there is nothing to follow. */
  reason?: 'target_changed' | 'target_not_found' | 'target_not_reached'
}

function sameRange(a: SourceRange, b: SourceRange): boolean {
  return a.every((position, index) => position === b[index])
}

/** Finds each place in a flow where the step of a question fails. */
export class FailureTargets {
  constructor(
    private readonly modules: IndexedModules,
    private readonly parts: StartParts,
    private readonly reach: FlowReach,
    private readonly nature: CallNature,
    private readonly fault: FailureInput['fault']
  ) {}

  of(target: Target): Sites {
    if ('range' in target) {
      return this.call(target)
    }
    if ('transport' in target) {
      const { transport, name, provider, version } = target
      const sent = [
        ...this.reach.sending(
          (via: Contract) =>
            via.transport === transport &&
            via.name === name &&
            (provider === undefined || via.provider === provider) &&
            (version === undefined || via.version == null || via.version === version)
        )
      ]
      const known = sent.length > 0 || entriesOf(target, this.parts).some(({ edge }) => edge.next)
      return this.found(
        sent.map((edge) => this.site(edge)),
        known
      )
    }
    const nodes = entriesOf(target, this.parts).flatMap(({ edge }) => edge.next ?? [])
    return this.found(
      nodes.flatMap((node) => this.function(node)),
      nodes.length > 0
    )
  }

  private call({ path, range, contentDigest }: Extract<Target, { range: unknown }>): Sites {
    const module = this.modules.at(path)
    if (!module) {
      return { sites: [], reason: 'target_not_found' }
    }
    if (contentDigest !== undefined && contentDigest !== module.contentDigest) {
      return { sites: [], reason: 'target_changed' }
    }
    const at = module.facts.calls.findIndex((call) => sameRange(call.range, range))
    if (at === -1) {
      return { sites: [], reason: 'target_not_found' }
    }
    const call = { module, at }
    // Where the call goes can be open. That it is the one that fails is what the question says.
    const [edge] = this.reach.edgesOf(call)
    const site: FailureSite = {
      ...arrivalOf(call, this.fault, this.nature),
      certain: true,
      unhandled: false,
      call,
      status: edge?.status ?? 'resolved',
      via: edge?.via,
      scope: 'flow'
    }
    return this.found(this.reach.runs(call) ? [site] : [], true)
  }

  /** Every call in the flow that runs a function, or the callers of the function the flow starts with. */
  private function(node: FlowNode): FailureSite[] {
    const near = this.reach.callers(node)
    const outer = near.length === 0 && this.reach.isEntry(node)
    const edges = outer ? this.reach.outerCallers(node) : near
    const scope = outer ? 'callers' : 'flow'
    const answer = this.nature.answer(node)
    return edges.flatMap((edge): FailureSite[] => {
      if (edge.kind === 'call' || edge.kind === 'may_dispatch') {
        return [{ ...this.site(edge), scope }]
      }
      const arrival = arrivalAt(edge, { delivery: answer, certain: true })
      const { call, status, via } = edge
      return arrival ? [{ ...arrival, call, status, via, scope }] : []
    })
  }

  private site({ call, status, via }: CallEdge): FailureSite {
    return {
      ...arrivalOf(call, this.fault, this.nature),
      certain: status === 'resolved',
      unhandled: false,
      call,
      status,
      via,
      scope: 'flow'
    }
  }

  private found(sites: FailureSite[], exists: boolean): Sites {
    return sites.length > 0
      ? { sites }
      : { sites, reason: exists ? 'target_not_reached' : 'target_not_found' }
  }
}
