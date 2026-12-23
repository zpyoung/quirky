import type { AvatarTurnContext } from './avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'
import type { ResolvedAvatarTarget } from './avatar-target-resolution'
import { buildTurnScope } from './avatar-turn-scope'

function userText(turn: AvatarTurnContext | null): string | null {
  const text = turn?.origin === 'user' ? turn.userText?.trim() : null
  return text ? text : null
}

const MERGE_TARGET = String.raw`(?:#[1-9]\d*|[\p{L}\p{N}][\p{L}\p{N}_.:/-]*(?:\s+#[1-9]\d*)?)`
const MERGE_REQUEST = new RegExp(
  String.raw`^(?:please\s+)?(?:go ahead and\s+)?(?:squash(?:\s+and)?\s+)?merge\s+${MERGE_TARGET}(?:\s+now)?(?:\s*,?\s+(?:then|and)\s+(?:merge\s+)?${MERGE_TARGET}(?:\s+now)?)*[.!]?$`,
  'iu'
)

/** A target explicitly named in a simple unconditional merge command. */
export type RequestedAvatarMerge = { selector: string; reviewNumber: number | null }

/** Parses only simple unconditional commands; richer phrasing still needs a rule or card. */
export function requestedAvatarMerges(turn: AvatarTurnContext | null): RequestedAvatarMerge[] {
  const text = userText(turn)
  if (text === null || !MERGE_REQUEST.test(text)) {
    return []
  }
  const targets = text
    .replace(/^(?:please\s+)?(?:go ahead and\s+)?(?:squash(?:\s+and)?\s+)?merge\s+/iu, '')
    .replace(/[.!]$/u, '')
    .split(/\s*,?\s+(?:then|and)\s+(?:merge\s+)?/iu)
  return targets.map((target) => {
    const parts = target.replace(/\s+now$/iu, '').split(/\s*#/u)
    return { selector: parts[0], reviewNumber: parts[1] === undefined ? null : Number(parts[1]) }
  })
}

/** Binds a direct merge request to this target, without inheriting the turn's other targets. */
export async function requestedMergeForTarget(
  turn: AvatarTurnContext | null,
  rpc: AvatarRpcPort,
  resolved: ResolvedAvatarTarget
): Promise<number[] | 'current-review' | null> {
  const requests = requestedAvatarMerges(turn)
  if (turn === null || requests.length === 0 || resolved.worktreeId === null) {
    return null
  }
  const screen = turn.screenContext
  const onScreen =
    screen !== null &&
    screen.worktreeId === resolved.worktreeId &&
    (screen.hostId ?? AVATAR_LOCAL_HOST_ID) === resolved.target.hostId
  const numbers: number[] = []
  for (const request of requests) {
    const implicitTarget = request.selector === '' || /^(?:it|this|that)$/iu.test(request.selector)
    const scope = implicitTarget
      ? null
      : await buildTurnScope(
          { ...turn, userText: request.selector, screenContext: null },
          { rpc, hostIds: () => [resolved.target.hostId] }
        )
    const matches = implicitTarget
      ? onScreen
      : scope !== null && scope.repoIds.length === 1 && scope.repoIds[0] === resolved.context.repoId
    if (!matches) {
      continue
    }
    if (request.reviewNumber === null) {
      if (onScreen) {
        return 'current-review'
      }
    } else if (Number.isSafeInteger(request.reviewNumber)) {
      numbers.push(request.reviewNumber)
    }
  }
  return numbers.length === 0 ? null : numbers
}

function normalized(text: string): string {
  return text.normalize('NFKC').replace(/\s+/gu, ' ').trim()
}

/** True only for a verbatim reply supplied by the user, not an answer inferred from agent text. */
export function userSuppliedReply(turn: AvatarTurnContext | null, reply: string): boolean {
  const text = userText(turn)
  if (text === null) {
    return false
  }
  const supplied = normalized(reply)
  const request = normalized(text)
  if (supplied.length > 0 && supplied === request) {
    return true
  }
  const answer = supplied.replace(/^(?:From (?:the )?user|User['’]s answers): /u, '')
  if (answer.length === 0) {
    return false
  }
  if (request === answer) {
    return true
  }
  const separator = request.indexOf(': ')
  const instruction = request.slice(0, separator)
  return (
    separator > 0 &&
    /^(?:please\s+)?(?:tell|message|reply to|send to|pass to)\s+[\p{L}\p{N}_.:@/-]+$/iu.test(
      instruction
    ) &&
    request.slice(separator + 2) === answer
  )
}
