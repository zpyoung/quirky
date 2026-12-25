import type { LoopNestedWork, LoopWorkCause } from '../fork-loops/loop-nested-work'
import type { RequestScope } from './plugin-requests'

/** Null where Loops doesn't run, so nothing is charged or refused. */
export type LoopWorkPort = () => Pick<
  LoopNestedWork,
  'begin' | 'scopeRequested' | 'scopeGranted' | 'scopeRefused'
> | null

/** For whom the running command works. It stays with the host: no plugin is told of a loop. */
export function loopWorkCauseOf(
  scope: Pick<RequestScope, 'loopWork' | 'caller'> | undefined
): LoopWorkCause {
  const kind = scope?.caller?.kind
  return (
    scope?.loopWork ?? {
      payer: null,
      isPerson: kind === 'desktop' || kind === 'paired-device',
      problem: null
    }
  )
}

/** Only a command that says something about a loop hands it on. */
export function isLoopWork(cause: LoopWorkCause | undefined): cause is LoopWorkCause {
  return cause !== undefined && (cause.payer !== null || cause.isPerson || cause.problem !== null)
}
