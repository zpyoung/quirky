import { useState } from 'react'
import { View } from 'react-native'
import type { AvatarCoverableKind } from '../../../src/shared/avatar/avatar-types'
import type { RpcClient } from '../transport/rpc-client'
import type { AvatarFloorHold } from './avatar-floor-holds'
import { AvatarFloorHoldCard } from './AvatarFloorHoldCard'

/** Each kind a rule can cover, in plain words, for the rules screen. */
export const AVATAR_ITEM_KIND_LABELS: Readonly<Record<AvatarCoverableKind, string>> = {
  'workstream-decision': 'Workstream decision',
  'workstream-escalation': 'Workstream escalation',
  'heimdall-approval': 'Watcher approval',
  'heimdall-escalation': 'Watcher escalation',
  'loop-needs-you': 'Loop',
  'loop-paused': 'Loop paused',
  'loop-cap': 'Loop at its cap',
  ask: 'Question',
  failed: 'Failed',
  finished: 'Finished',
  reopened: 'Reopened',
  permission: 'Permission prompt',
  'chat-prompt': 'Chat prompt',
  approval: 'Approval',
  'agent-finished': 'Agent finished',
  'ci-failing': 'Checks failing',
  'pr-ready': 'PR ready to merge',
  'pr-merged': 'PR merged',
  'orchestration-gate': 'Orchestration gate',
  'agent-tool-request': 'Agent tool request'
}

export type FloorHoldQueue = {
  /** The avatar's floor holds, first to time out first, less the ones answered here. */
  holds: readonly AvatarFloorHold[]
  markHoldAnswered: (hold: AvatarFloorHold) => void
}

/** Holds the avatar's floor is waiting on, less those this phone already answered. */
export function useFloorHoldQueue(floorHolds: readonly AvatarFloorHold[]): FloorHoldQueue {
  const [answeredHolds, setAnsweredHolds] = useState<ReadonlySet<string>>(new Set())
  return {
    holds: floorHolds.filter((hold) => !answeredHolds.has(hold.askId)),
    markHoldAnswered: (hold) => setAnsweredHolds((previous) => new Set(previous).add(hold.askId))
  }
}

/** The avatar's floor holds, each with its Approve and Decline; the rest of Needs you is the shared list. */
export function AvatarFloorHolds({
  client,
  queue,
  onAnswered
}: {
  client: RpcClient | null
  queue: FloorHoldQueue
  onAnswered: () => void
}) {
  return (
    <View>
      {queue.holds.map((hold) => (
        <AvatarFloorHoldCard
          key={hold.askId}
          client={client}
          hold={hold}
          kicker="always comes to you"
          hasNext={false}
          onAnswered={() => {
            queue.markHoldAnswered(hold)
            onAnswered()
          }}
          onNext={() => {}}
        />
      ))}
    </View>
  )
}
