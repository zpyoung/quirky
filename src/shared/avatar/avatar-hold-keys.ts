import { avatarTargetKey, type InboxItem } from './avatar-types'

/** What an item's `holdKey` names, by its fixed format. */
export type ParsedHoldKey =
  | { kind: 'ask'; hostId: string; askId: string }
  | { kind: 'workstream-decision'; workstreamId: string; decisionId: string }
  | { kind: 'workstream-escalation'; askId: string }
  | { kind: 'heimdall'; watcherId: string; entryId: string }
  | { kind: 'loop'; loopId: string; event: string }
  | { kind: 'session'; sessionId: string; turnId: string }
  | { kind: 'automation'; runId: string }

function splitLast(text: string): [string, string] | null {
  const at = text.lastIndexOf(':')
  return at <= 0 || at === text.length - 1 ? null : [text.slice(0, at), text.slice(at + 1)]
}

function splitFirst(text: string): [string, string] | null {
  const at = text.indexOf(':')
  return at <= 0 || at === text.length - 1 ? null : [text.slice(0, at), text.slice(at + 1)]
}

/**
 * Parses `ask:<hostId>:<askId>`, `wsdec:<workstreamId>:<decisionId>`, `wsesc:<askId>`,
 * `heimdall:<watcherId>:<entryId>`, `loop:<loopId>:<event>`, `session:<sessionId>:<turnId>` and
 * `automation:<runId>`. Null for anything else.
 */
export function parseHoldKey(holdKey: string): ParsedHoldKey | null {
  const head = splitFirst(holdKey)
  if (head === null) {
    return null
  }
  const [prefix, rest] = head
  switch (prefix) {
    case 'ask': {
      const parts = splitLast(rest)
      return parts && { kind: 'ask', hostId: parts[0], askId: parts[1] }
    }
    case 'wsdec': {
      const parts = splitFirst(rest)
      return parts && { kind: 'workstream-decision', workstreamId: parts[0], decisionId: parts[1] }
    }
    case 'wsesc':
      return { kind: 'workstream-escalation', askId: rest }
    case 'heimdall': {
      const parts = splitFirst(rest)
      return parts && { kind: 'heimdall', watcherId: parts[0], entryId: parts[1] }
    }
    case 'loop': {
      const parts = splitLast(rest)
      return parts && { kind: 'loop', loopId: parts[0], event: parts[1] }
    }
    case 'session': {
      const parts = splitFirst(rest)
      return parts && { kind: 'session', sessionId: parts[0], turnId: parts[1] }
    }
    case 'automation':
      return { kind: 'automation', runId: rest }
    default:
      return null
  }
}

/** Formats a hold key; `parseHoldKey(holdKeyOf(key))` gives `key` back. */
export function holdKeyOf(key: ParsedHoldKey): string {
  switch (key.kind) {
    case 'ask':
      return `ask:${key.hostId}:${key.askId}`
    case 'workstream-decision':
      return `wsdec:${key.workstreamId}:${key.decisionId}`
    case 'workstream-escalation':
      return `wsesc:${key.askId}`
    case 'heimdall':
      return `heimdall:${key.watcherId}:${key.entryId}`
    case 'loop':
      return `loop:${key.loopId}:${key.event}`
    case 'session':
      return `session:${key.sessionId}:${key.turnId}`
    case 'automation':
      return `automation:${key.runId}`
  }
}

/**
 * The `avatarTargetKey`s an item is about, on the item's host: its loop, watcher or workstream by
 * its hold key, and the worktree and workstream its source names.
 */
export function inboxItemTargetKeys(
  item: Pick<InboxItem, 'holdKey' | 'hostId' | 'source'>
): string[] {
  const keys = new Set<string>()
  const add = (kind: 'loop' | 'watcher' | 'workstream' | 'worktree', id: string): void => {
    keys.add(avatarTargetKey({ kind, id, hostId: item.hostId }))
  }
  const parsed = parseHoldKey(item.holdKey)
  if (parsed?.kind === 'loop') {
    add('loop', parsed.loopId)
  } else if (parsed?.kind === 'heimdall') {
    add('watcher', parsed.watcherId)
  } else if (parsed?.kind === 'workstream-decision') {
    add('workstream', parsed.workstreamId)
  }
  if (item.source.workstreamId) {
    add('workstream', item.source.workstreamId)
  }
  if (item.source.worktreeId) {
    add('worktree', item.source.worktreeId)
  }
  return [...keys]
}
