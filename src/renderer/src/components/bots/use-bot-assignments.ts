import { useEffect, useState } from 'react'
import type { BotAssignmentView } from '../../../../shared/bots/bot-assignment-types'
import type { BotsAssignmentsResult } from '../../../../shared/rpc-contract/bots-params'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'

const LOCAL = { kind: 'local' } as const
const POLL_MS = 5_000

/**
 * The assignment trees for a bot or a workstream on this machine's host, polled while mounted.
 * Null until the first read, and while the host is too old to keep assignments. `version` reads
 * again at once after a change.
 */
export function useBotAssignments(
  scope: { botId?: string; workstreamId?: string },
  version: number
): BotAssignmentView[] | null {
  const [assignments, setAssignments] = useState<BotAssignmentView[] | null>(null)
  const { botId, workstreamId } = scope
  useEffect(() => {
    const params =
      botId !== undefined ? { botId } : workstreamId !== undefined ? { workstreamId } : null
    if (params === null) {
      setAssignments(null)
      return
    }
    let live = true
    const read = (): void => {
      callRuntimeRpc<BotsAssignmentsResult>(LOCAL, 'bots.assignments', params).then(
        (result) => {
          if (live) {
            setAssignments(result.assignments)
          }
        },
        () => {
          if (live) {
            setAssignments(null)
          }
        }
      )
    }
    read()
    const timer = setInterval(read, POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [botId, workstreamId, version])
  return assignments
}

/** Your cancel or retry of one assignment; the host refuses one that moved on. */
export function actOnBotAssignment(
  assignmentId: string,
  action: 'cancel' | 'retry'
): Promise<unknown> {
  return callRuntimeRpc(LOCAL, 'bots.assignmentAction', { assignmentId, action })
}
