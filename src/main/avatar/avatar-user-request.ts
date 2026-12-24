import type { AvatarTurnContext } from './avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'
import { resolveAvatarTarget, type ResolvedAvatarTarget } from './avatar-target-resolution'
import { buildTurnScope, targetFromKey } from './avatar-turn-scope'
import { avatarTargetKey } from '../../shared/avatar/avatar-types'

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
  resolved: ResolvedAvatarTarget,
  ruleAllowsTarget = false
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
    if (/^(?:main|master)$/iu.test(request.selector)) {
      continue
    }
    const implicitTarget = request.selector === '' || /^(?:it|this|that)$/iu.test(request.selector)
    const scope = implicitTarget
      ? null
      : await buildTurnScope(
          { ...turn, userText: request.selector, screenContext: null },
          { rpc, hostIds: () => [resolved.target.hostId] }
        )
    const matches = implicitTarget
      ? onScreen || (ruleAllowsTarget && request.reviewNumber !== null)
      : scope !== null &&
        (scope.worktreeIds.length > 0
          ? scope.worktreeIds.length === 1 && scope.worktreeIds.includes(resolved.worktreeId)
          : scope.repoIds.length === 1 && scope.repoIds[0] === resolved.context.repoId)
    if (!matches) {
      continue
    }
    if (request.reviewNumber === null) {
      if (onScreen || scope?.worktreeIds.includes(resolved.worktreeId)) {
        return 'current-review'
      }
    } else if (Number.isSafeInteger(request.reviewNumber)) {
      numbers.push(request.reviewNumber)
    }
  }
  return numbers.length === 0 ? null : numbers
}

/** A named branch constrains a standing merge rule; a repo name or pronoun does not replace it. */
export async function mergeRequestRestrictsWorktree(
  turn: AvatarTurnContext | null,
  rpc: AvatarRpcPort,
  hostId: string
): Promise<boolean> {
  for (const request of requestedAvatarMerges(turn)) {
    if (/^(?:main|master)$/iu.test(request.selector)) {
      return true
    }
    if (request.selector === '' || /^(?:it|this|that)$/iu.test(request.selector)) {
      continue
    }
    if (turn === null) {
      return true
    }
    try {
      const scope = await buildTurnScope(
        { ...turn, userText: request.selector, screenContext: null },
        { rpc, hostIds: () => [hostId], requireCompleteCatalog: true }
      )
      if (scope.worktreeIds.length > 0) {
        return true
      }
    } catch {
      return true
    }
  }
  return false
}

/**
 * A standing rule can delegate when any waking source names the target or its repository on the
 * same host. For a named verb other than a merge, so can a card of the avatar gate's own that you
 * approved in this wake.
 */
export async function wakeCoversTarget(
  turn: AvatarTurnContext | null,
  rpc: AvatarRpcPort,
  resolved: ResolvedAvatarTarget | null,
  verb: string | null = null
): Promise<boolean> {
  if (turn?.origin !== 'inbox' || resolved === null) {
    return false
  }
  const keys =
    verb === null || verb === 'hostedReview.merge'
      ? turn.batchTargetKeys
      : [...turn.batchTargetKeys, ...(turn.approvedTargetKeys ?? [])]
  for (const key of keys) {
    if (key === avatarTargetKey(resolved.target)) {
      return true
    }
    const target = targetFromKey(key)
    if (target === null || target.hostId !== resolved.target.hostId) {
      continue
    }
    try {
      const wake = await resolveAvatarTarget(rpc, target)
      if (wake.context.repoId !== null && wake.context.repoId === resolved.context.repoId) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

/** Without delegated authority, every waking source must cover the target on the same host. */
export async function wakeScopeCoversTarget(
  turn: AvatarTurnContext | null,
  rpc: AvatarRpcPort,
  resolved: ResolvedAvatarTarget | null
): Promise<boolean> {
  if (turn?.origin !== 'inbox' || resolved === null || turn.batchTargetKeys.length === 0) {
    return false
  }
  for (const key of turn.batchTargetKeys) {
    if (!(await wakeCoversTarget({ ...turn, batchTargetKeys: [key] }, rpc, resolved))) {
      return false
    }
  }
  return true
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

/**
 * Who the user's message sends a reply to: any waiting agent, a Claude (also one of unknown type),
 * or the agent with that name.
 */
export type UserReplyRecipient =
  | { kind: 'any' }
  | { kind: 'claude' }
  | { kind: 'named'; name: string }

/** How the user's message addresses a reply: the project it names, and the agent. */
export type UserReplyAddress = { project: string | null; recipient: UserReplyRecipient }

const ADDRESSED_INSTRUCTION =
  /^(?:for\s+([^,]+?),\s*)?(?:please\s+)?(?:tell|message|reply to|send to|pass to)\s+(that\s+|the\s+|this\s+)?([\p{L}\p{N}_.:@/-]+)$/iu

function addressedRecipient(article: string | undefined, word: string): UserReplyRecipient {
  const generic = article === undefined ? null : word.normalize('NFKC').toLowerCase()
  if (generic === 'agent') {
    return { kind: 'any' }
  }
  return generic === 'claude' ? { kind: 'claude' } : { kind: 'named', name: word }
}

/**
 * Reads a reply that is the user's own words, as `userSuppliedReply` does, and also accepts
 * "For <project>, tell that Claude: <reply>". Null when the reply isn't exactly their words.
 */
export function addressedUserReply(
  turn: AvatarTurnContext | null,
  reply: string
): UserReplyAddress | null {
  const text = userText(turn)
  if (text === null) {
    return null
  }
  const supplied = normalized(reply)
  const request = normalized(text)
  const answer = supplied.replace(/^(?:From (?:the )?user|User['’]s answers): /u, '')
  if (answer.length === 0) {
    return null
  }
  const separator = request.indexOf(': ')
  const match = separator > 0 ? ADDRESSED_INSTRUCTION.exec(request.slice(0, separator)) : null
  const address: UserReplyAddress = {
    project: match?.[1]?.trim() ?? null,
    recipient: match === null ? { kind: 'any' } : addressedRecipient(match[2], match[3])
  }
  if (request === supplied || request === answer) {
    return address
  }
  return match !== null && request.slice(separator + 2) === answer ? address : null
}
