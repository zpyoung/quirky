import {
  nativeChatApprovalDecision,
  nativeChatWorkRunTestVerdict,
  nativeChatWorkRunToolOutcome,
  type NativeChatWorkRunStep
} from '../../../../shared/native-chat-work-run-steps'
import type { ChatTranscriptSource } from './chat-transcript-plan'

/** A run's steps as the shared run rules read them, in the plan's order. A key with no source,
 *  or a source that is not a step, draws nothing and counts for nothing. */
export function chatWorkRunSteps(
  stepKeys: readonly string[],
  sources: ReadonlyMap<string, ChatTranscriptSource>,
  turnEnded: boolean
): NativeChatWorkRunStep[] {
  return stepKeys.flatMap((key): NativeChatWorkRunStep[] => {
    const source = sources.get(key)
    if (source?.kind === 'call') {
      const { call } = source
      const { body } = call
      return [
        {
          key,
          kind: 'tool',
          name: body.name,
          input: body.input,
          observedAt: call.observedAt,
          outcome: nativeChatWorkRunToolOutcome(body, turnEnded),
          ...(body.timing ? { timing: body.timing } : {}),
          ...(body.durationMs === undefined ? {} : { durationMs: body.durationMs }),
          ...(body.exitCode === undefined ? {} : { exitCode: body.exitCode }),
          ...nativeChatWorkRunTestVerdict(source.test)
        }
      ]
    }
    if (source?.kind !== 'block') {
      return []
    }
    const { block } = source
    switch (block.type) {
      case 'reasoning':
        return [
          {
            key,
            kind: 'thought',
            observedAt: block.observedAt,
            running: block.streaming && !turnEnded,
            ...(block.completedAt === undefined ? {} : { completedAt: block.completedAt })
          }
        ]
      case 'skill-use':
        return [{ key, kind: 'skill', observedAt: block.item.observedAt }]
      case 'ask': {
        const { body } = block.item
        if (body.kind !== 'approval') {
          return []
        }
        const { resolvedAt } = body.resolution
        return [
          {
            key,
            kind: 'approval',
            observedAt: block.item.observedAt,
            decision: nativeChatApprovalDecision(body),
            ...(resolvedAt === null ? {} : { resolvedAt })
          }
        ]
      }
      default:
        return []
    }
  })
}
