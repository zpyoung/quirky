import type { Delivery, FrameOutcome } from './failed-call'
import type { FaultKind } from './failure-contract'
import { sentOver, type CallNature } from './call-nature'
import type { CallEdge, CallSite } from './flow-reach'
import { iterates } from './listed-steps'
import { chainOf, promiseUse } from './promise-use'

export type Arrival = {
  delivery: Delivery
  certain: boolean
  /** Set when nothing can take the failure of what the call started. */
  unhandled: boolean
}

type Leaves = NonNullable<FrameOutcome['leaves']>

function makesPromise({ module, at }: CallSite): boolean {
  const target = module.target(module.links.calls[at]!.target)
  return (
    module.facts.calls[at]!.kind === 'new' &&
    target.to === 'global' &&
    target.members.join('.') === 'Promise'
  )
}

/** How the failure of a function handed to a call gets to the function that made the call. */
function fromCallback(call: CallSite, { delivery, certain }: Leaves): Arrival {
  const { module, at } = call
  if (chainOf(module, at) || makesPromise(call)) {
    return { delivery: 'async', certain, unhandled: false }
  }
  if (!iterates(module, at)) {
    return { delivery: 'callback', certain: false, unhandled: false }
  }
  if (delivery === 'sync') {
    // Only the name of the method says that it belongs to a list.
    return { delivery, certain: false, unhandled: false }
  }
  const { members } = module.facts.calls[at]!.target
  if (delivery === 'async' && members.at(-1) === 'forEach') {
    return { delivery: 'one_way', certain, unhandled: true }
  }
  return promiseUse(module, at).way === 'joined'
    ? { delivery: 'async', certain, unhandled: false }
    : { delivery: 'callback', certain: false, unhandled: false }
}

/** How a failure that leaves a function gets to one of its callers. Null when it doesn't. */
export function arrivalAt(edge: CallEdge, leaves: Leaves): Arrival | null {
  const { call, kind, via, status } = edge
  const certain = leaves.certain && status === 'resolved'
  const value = leaves.delivery === 'value'
  const handsOver = kind === 'queued' || kind === 'callback'
  // Registering a handler doesn't run it, and nothing waits for what a callback gives.
  if ((kind === 'callback' && via) || (handsOver && value)) {
    return null
  }
  if (kind === 'queued') {
    return { delivery: 'one_way', certain, unhandled: true }
  }
  if (kind === 'callback') {
    return fromCallback(call, { ...leaves, certain })
  }
  const over = via ? sentOver(call.module, call.at, via.transport) : 'direct'
  if (over === 'answered') {
    return { delivery: value ? 'value' : 'async', certain, unhandled: false }
  }
  if (over === 'one_way' || (via?.transport === 'event' && leaves.delivery !== 'sync')) {
    return value ? null : { delivery: 'one_way', certain, unhandled: true }
  }
  return { delivery: leaves.delivery, certain, unhandled: false }
}

/** How a call that fails itself shows it to the function around it. */
export function arrivalOf(
  { module, at }: CallSite,
  fault: FaultKind,
  nature: CallNature
): Pick<Arrival, 'delivery'> {
  const found = nature.of(module, at)
  // Something that waits for an answer gives a promise, whatever it is called.
  const waits = found === 'unknown' && (fault === 'timeout' || fault === 'lost_acknowledgement')
  return { delivery: waits ? 'async' : found }
}
