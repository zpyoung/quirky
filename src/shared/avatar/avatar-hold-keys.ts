import { avatarTargetKey, isAvatarItemKind, type InboxItem } from './avatar-types'

/** What an item's `holdKey` names, by its fixed format. */
export type ParsedHoldKey =
  | { kind: 'ask'; hostId: string; askId: string }
  | { kind: 'workstream-decision'; workstreamId: string; decisionId: string }
  | { kind: 'workstream-escalation'; askId: string }
  | { kind: 'heimdall'; watcherId: string; entryId: string }
  | { kind: 'loop'; loopId: string; event: string }
  | { kind: 'session'; sessionId: string; turnId: string }
  | { kind: 'automation'; runId: string }
  | { kind: 'workstream-milestone'; workstreamId: string; at: string }
  | { kind: 'permission'; paneKey: string; startedAt: string }
  | { kind: 'chat-prompt'; sessionId: string; promptId: string }
  | { kind: 'approval'; hostId: string; askId: string }
  | { kind: 'agent-finished'; workspaceKey: string; at: string }
  | { kind: 'ci-failing'; repoKey: string; branch: string; prNumber: number }
  | { kind: 'pr-ready'; repoKey: string; branch: string; prNumber: number }
  | { kind: 'pr-merged'; repoKey: string; branch: string; prNumber: number }
  | { kind: 'bot-orphan'; botId: string; targetKey: string }
  | { kind: 'issue-workflow'; hostId: string; subject: IssueWorkflowHoldSubject }

/** What an issue workflow item is about: one offer, one revision's exact text, or one step's attention flag. */
export type IssueWorkflowHoldSubject =
  | { type: 'offer'; offerId: string }
  | { type: 'revision'; workflowUid: string; rev: number; contentHash: string }
  | { type: 'attention'; runId: string; stepId: string }

function splitLast(text: string): [string, string] | null {
  const at = text.lastIndexOf(':')
  return at <= 0 || at === text.length - 1 ? null : [text.slice(0, at), text.slice(at + 1)]
}

function splitFirst(text: string): [string, string] | null {
  const at = text.indexOf(':')
  return at <= 0 || at === text.length - 1 ? null : [text.slice(0, at), text.slice(at + 1)]
}

/** `<repoKey>::<branch>:<prNumber>` with the first two percent-encoded, so `:` and `::` inside either never split the key. */
function parsePullRequestKey(
  rest: string
): { repoKey: string; branch: string; prNumber: number } | null {
  const separator = rest.indexOf('::')
  if (separator <= 0) {
    return null
  }
  const branchAndNumber = splitLast(rest.slice(separator + 2))
  const prNumber = Number(branchAndNumber?.[1])
  if (branchAndNumber === null || !Number.isInteger(prNumber)) {
    return null
  }
  try {
    return {
      repoKey: decodeURIComponent(rest.slice(0, separator)),
      branch: decodeURIComponent(branchAndNumber[0]),
      prNumber
    }
  } catch {
    return null
  }
}

function pullRequestKeyOf(key: { repoKey: string; branch: string; prNumber: number }): string {
  return `${encodeURIComponent(key.repoKey)}::${encodeURIComponent(key.branch)}:${key.prNumber}`
}

const ISSUE_WORKFLOW_OFFER = /^(.+):offer:([^:]+)$/
const ISSUE_WORKFLOW_REVISION = /^(.+):rev:([^:]+):(\d+):([^:]+)$/
const ISSUE_WORKFLOW_ATTENTION = /^(.+):attention:([^:]+):([^:]+)$/

function parseIssueWorkflowKey(rest: string): ParsedHoldKey | null {
  const offer = ISSUE_WORKFLOW_OFFER.exec(rest)
  if (offer) {
    return {
      kind: 'issue-workflow',
      hostId: offer[1],
      subject: { type: 'offer', offerId: offer[2] }
    }
  }
  const revision = ISSUE_WORKFLOW_REVISION.exec(rest)
  if (revision) {
    return {
      kind: 'issue-workflow',
      hostId: revision[1],
      subject: {
        type: 'revision',
        workflowUid: revision[2],
        rev: Number(revision[3]),
        contentHash: revision[4]
      }
    }
  }
  const attention = ISSUE_WORKFLOW_ATTENTION.exec(rest)
  return attention
    ? {
        kind: 'issue-workflow',
        hostId: attention[1],
        subject: { type: 'attention', runId: attention[2], stepId: attention[3] }
      }
    : null
}

function issueWorkflowKeyOf(key: Extract<ParsedHoldKey, { kind: 'issue-workflow' }>): string {
  const { subject } = key
  switch (subject.type) {
    case 'offer':
      return `iwf:${key.hostId}:offer:${subject.offerId}`
    case 'revision':
      return `iwf:${key.hostId}:rev:${subject.workflowUid}:${subject.rev}:${subject.contentHash}`
    case 'attention':
      return `iwf:${key.hostId}:attention:${subject.runId}:${subject.stepId}`
  }
}

/**
 * Parses `ask:<hostId>:<askId>`, `wsdec:<workstreamId>:<decisionId>`, `wsesc:<askId>`,
 * `heimdall:<watcherId>:<entryId>`, `loop:<loopId>:<event>`, `session:<sessionId>:<turnId>`,
 * `automation:<runId>`, `wsmile:<workstreamId>:<at>`, `perm:<paneKey>:<startedAt>`,
 * `chat:<sessionId>:<promptId>`, `approval:<hostId>:<askId>`, `done:<workspaceKey>:<at>` and
 * `ci:`, `pr-ready:` and `pr-merged:` followed by `<repoKey>::<branch>:<prNumber>`, and
 * `bot-orphan:<botId>:<targetKey>`, and the issue workflow keys `iwf:<hostId>:offer:<offerId>`,
 * `iwf:<hostId>:rev:<workflowUid>:<rev>:<contentHash>` and
 * `iwf:<hostId>:attention:<runId>:<stepId>`. Null for anything else.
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
    case 'wsmile': {
      const parts = splitLast(rest)
      return parts && { kind: 'workstream-milestone', workstreamId: parts[0], at: parts[1] }
    }
    case 'perm': {
      const parts = splitLast(rest)
      return parts && { kind: 'permission', paneKey: parts[0], startedAt: parts[1] }
    }
    case 'chat': {
      const parts = splitFirst(rest)
      return parts && { kind: 'chat-prompt', sessionId: parts[0], promptId: parts[1] }
    }
    case 'approval': {
      const parts = splitLast(rest)
      return parts && { kind: 'approval', hostId: parts[0], askId: parts[1] }
    }
    case 'done': {
      const parts = splitLast(rest)
      return parts && { kind: 'agent-finished', workspaceKey: parts[0], at: parts[1] }
    }
    case 'ci': {
      const key = parsePullRequestKey(rest)
      return key && { kind: 'ci-failing', ...key }
    }
    case 'pr-ready': {
      const key = parsePullRequestKey(rest)
      return key && { kind: 'pr-ready', ...key }
    }
    case 'pr-merged': {
      const key = parsePullRequestKey(rest)
      return key && { kind: 'pr-merged', ...key }
    }
    case 'bot-orphan': {
      const parts = splitFirst(rest)
      return parts && { kind: 'bot-orphan', botId: parts[0], targetKey: parts[1] }
    }
    case 'iwf':
      return parseIssueWorkflowKey(rest)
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
    case 'workstream-milestone':
      return `wsmile:${key.workstreamId}:${key.at}`
    case 'permission':
      return `perm:${key.paneKey}:${key.startedAt}`
    case 'chat-prompt':
      return `chat:${key.sessionId}:${key.promptId}`
    case 'approval':
      return `approval:${key.hostId}:${key.askId}`
    case 'agent-finished':
      return `done:${key.workspaceKey}:${key.at}`
    case 'ci-failing':
      return `ci:${pullRequestKeyOf(key)}`
    case 'pr-ready':
      return `pr-ready:${pullRequestKeyOf(key)}`
    case 'pr-merged':
      return `pr-merged:${pullRequestKeyOf(key)}`
    case 'bot-orphan':
      return `bot-orphan:${key.botId}:${key.targetKey}`
    case 'issue-workflow':
      return issueWorkflowKeyOf(key)
  }
}

/**
 * The `avatarTargetKey`s an item is about, on the item's host: its loop, watcher or workstream by
 * its hold key, and the worktree and workstream its source names. Kinds only Needs you records
 * name no target, so the avatar's gate never treats them as an open item on a worktree.
 */
export function inboxItemTargetKeys(
  item: Pick<InboxItem, 'holdKey' | 'hostId' | 'source'> & { kind?: InboxItem['kind'] }
): string[] {
  if (item.kind !== undefined && !isAvatarItemKind(item.kind)) {
    return []
  }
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
