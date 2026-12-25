import type { ReviewBehaviorHost } from '../../../behavior-review/review-behavior'
import { BehaviorReviews } from '../../../behavior-review/behavior-reviews'
import { ComparedTreesReader } from '../../../behavior-review/compared-trees'
import type { RpcContext } from '../core'
import { rpcCallerOperationKey } from '../rpc-caller-identity'
import { currentPluginService } from './plugins'

// One of each, so a turn, a branch and a hosted review of the same trees share a run.
const reviews = new BehaviorReviews(currentPluginService)
const trees = new ComparedTreesReader()

/** What a behavior read needs from this host, with the authority of whoever called. */
export function reviewBehaviorHost({ caller, signal }: RpcContext): ReviewBehaviorHost {
  return {
    plugins: currentPluginService(),
    reviews,
    trees,
    reader:
      caller && caller.kind !== 'avatar'
        ? { kind: caller.kind, subject: rpcCallerOperationKey(caller) }
        : null,
    signal: signal ?? new AbortController().signal
  }
}
