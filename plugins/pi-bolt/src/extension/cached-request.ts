// Weighs a shorter request against what the provider's prompt cache already holds. A cache repeats a
// request only up to its first change, so shortening old output makes all that follows new.

import { member } from './pi-event-values'
import { requestMessages } from './request-parts'

/** Saving this many times what has to be sent anew pays for itself within a few requests. */
const SAVED_FOR_EACH_RESENT = 2
/** From here on, room in the context window is worth more than the cache. */
const FULL_WINDOW = 0.5
const WORTH_MAKING_ROOM = 0.1

/** A part of a request as text, without the marks that move with the cache. */
export function withoutCacheMarks(
  value: unknown,
  read: (part: unknown) => unknown = (part) => part
): string {
  const plain = (key: string, part: unknown) => (key === 'cache_control' ? undefined : read(part))
  return JSON.stringify(value, plain) ?? ''
}

/** What a request holds before and in each message. */
export function cachedParts(payload: unknown): string[] {
  const before = ['tools', 'system', 'instructions', 'systemInstruction', 'config', 'toolConfig']
  return [
    before.map((name) => withoutCacheMarks(member(payload, name))).join('\n'),
    ...requestMessages(payload).map((message) => withoutCacheMarks(message))
  ]
}

/** Whether a provider caches only up to marks. Then a change can cost the whole conversation, since
 *  the last mark before it may be the one on the system prompt. */
export function hasCacheMarks(payload: unknown): boolean {
  return JSON.stringify(requestMessages(payload)).includes('"cache_control":{')
}

type Candidate = { message: number; saved: number }

type LastRequest = {
  /** Its `cachedParts`. */
  sent: readonly string[]
  hasMarks: boolean
}

/**
 * Which of `candidates`, in the order they stand, are worth shortening now. `parts` is the request
 * without them shortened, and `window` how much of the context window it may fill, in characters.
 */
export function worthShortening<Item extends Candidate>(
  candidates: readonly Item[],
  parts: readonly string[],
  { sent, hasMarks }: LastRequest,
  window: number | null
): Item[] {
  const changedAt = parts.findIndex((part, at) => part !== sent[at])
  const cachedUntil = changedAt === -1 ? parts.length : changedAt
  // The first part comes before the messages.
  const isCached = ({ message }: Item): boolean => message + 1 < cachedUntil
  const cached = candidates.filter(isCached)
  const size = (some: readonly string[]): number =>
    some.reduce((sum, { length }) => sum + length, 0)
  const total = size(parts)
  const isWorth = (from: number): boolean => {
    const saved = cached.slice(from).reduce((sum, one) => sum + one.saved, 0)
    const firstChange = hasMarks ? 1 : (cached[from]?.message ?? 0) + 1
    const resent = size(parts.slice(firstChange, cachedUntil)) - saved
    return (
      saved >= SAVED_FOR_EACH_RESENT * resent ||
      (window !== null && total >= window * FULL_WINDOW && saved >= total * WORTH_MAKING_ROOM)
    )
  }
  const start = cached.findIndex((_candidate, at) => isWorth(at))
  const left = new Set(start === -1 ? cached : cached.slice(0, start))
  return candidates.filter((candidate) => !left.has(candidate))
}
