// Whether two reads name the same chat: session, provider and execution place must all match.

import type { TraceSessionCaller } from './trace-observation-service'

export function sameTraceSession(
  a: TraceSessionCaller['record'],
  b: TraceSessionCaller['record'] | null
): boolean {
  return (
    b !== null &&
    a.sessionId === b.sessionId &&
    a.provider === b.provider &&
    a.location.executionHostId === b.location.executionHostId &&
    a.location.workspaceId === b.location.workspaceId &&
    a.location.workspaceKind === b.location.workspaceKind &&
    a.location.wslDistro === b.location.wslDistro
  )
}
