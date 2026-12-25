import {
  isTrajectoryUnknown,
  readTrajectoryEvent,
  type Known,
  type TrajectoryBody,
  type TrajectoryEnvelope,
  type TrajectoryEvent,
  type TrajectoryOutcome,
  type TrajectoryUnknown
} from '../../packages/plugin-sdk/trajectory'
import { contextTokensFromUsage } from '../agent-session-context-usage'
import { parseAgentJournalItemKey } from '../agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalToolCallItem,
  AgentJournalTurnLifecycle
} from '../agent-session-journal-types'
import type {
  AgentJournalTurnChangesItem,
  TurnChangesFile
} from '../agent-session-journal-v1-items'
import { readAgentJournalTurnOutcome } from '../agent-session-turn-record'
import { agentTurnVerdict } from '../agent-turn-outcome'
import type { NativeChatSubagentBlock } from '../native-chat-types'
import type { JournalAnswer, JournalEvidence } from './journal-evidence'
import type { JournalLaunch } from './journal-stretches'
import {
  JOURNAL_ID_LIMIT,
  JOURNAL_READ_EDIT_LIMIT,
  JOURNAL_TURN_FILE_LIMIT,
  type JournalGapReason,
  type JournalStretch,
  type JournalTrajectoryInput
} from './journal-trajectory-types'
import { fingerprintToken, plainToken, scopeToken } from './trajectory-token'

/** Rows restart at revision 1 when history is replaced, so each replacement starts higher. */
const REVISIONS_PER_REWIND = 1_000_000

const unknown = (reason: string): TrajectoryUnknown => ({ unknown: reason })
const NOT_REPORTED = unknown('not_reported')

const EDIT_CHANGE = {
  added: 'created',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed'
} as const satisfies Record<TurnChangesFile['status'], string>

export type PlacedStretch = JournalStretch & { agent: string; attempt: string }

type EventPlace = {
  /** Names the fact within the session. The event ID is derived from it alone. */
  fact: readonly string[]
  revision: number
  observedAt: number | null
  agent: string
  attempt: string
  turn: Known<string | null>
  actor: TrajectoryEnvelope['actor']
  span: string
  parentSpan: Known<string | null>
  basis?: TrajectoryEnvelope['provenance']['basis']
  snapshot?: TrajectoryEnvelope['snapshot']
  /** What is missing besides the fields that say so themselves. */
  missing?: readonly string[]
}

function count(value: number | undefined): Known<number> {
  const whole = Math.round(value ?? Number.NaN)
  return Number.isSafeInteger(whole) && whole >= 0 ? whole : NOT_REPORTED
}

/** Claude's writer stores 0 for a count the response left out. */
function cacheCount(value: number): Known<number> {
  return value === 0 ? unknown('zero_or_not_reported') : count(value)
}

function utcTime(milliseconds: number | null): Known<string> {
  const date = new Date(milliseconds ?? Number.NaN)
  const year = date.getUTCFullYear()
  return year >= 0 && year <= 9999 ? date.toISOString() : NOT_REPORTED
}

export function turnOutcome(
  turn: Pick<AgentJournalTurnLifecycle, 'turnId' | 'state' | 'outcome'>
): Known<TrajectoryOutcome> {
  const verdict = agentTurnVerdict({
    state: turn.state,
    outcome: readAgentJournalTurnOutcome(turn)
  })
  if (verdict === null) {
    return unknown('no_verdict')
  }
  return verdict === 'unconfirmed' ? unknown('unverifiable') : verdict
}

/** What decides how a stored call ended. */
export type StoredCallEnd = Pick<
  AgentJournalToolCallItem,
  'name' | 'state' | 'endedAs' | 'output' | 'mcpIdentity' | 'exitCode'
>

export function toolOutcome(call: StoredCallEnd, agent: string): Known<TrajectoryOutcome> {
  if (call.state === 'completed') {
    // Codex gives a web search no status: the row settles once it names an action.
    return agent === 'codex' && call.name === 'web_search' ? NOT_REPORTED : 'success'
  }
  if (call.endedAs === 'interrupted') {
    return 'interruption'
  }
  if (call.endedAs === 'unverifiable') {
    return unknown('unverifiable')
  }
  return isFailureProven(call, agent) ? 'failure' : unknown('failure_unproven')
}

/** A call its turn completed around also reads failed, and so does one that was declined. */
function isFailureProven(call: StoredCallEnd, agent: string): boolean {
  if (agent !== 'codex' || call.mcpIdentity) {
    return call.output !== undefined
  }
  // Codex keeps what a cut-off command had printed, and gives one that never ran -1.
  return call.exitCode !== undefined && call.exitCode > 0
}

function toolName(call: AgentJournalToolCallItem, agent: string): Known<string> {
  // Claude's placeholder for a result whose call was never seen.
  if (agent === 'claude' && call.name === 'tool' && call.input === null) {
    return unknown('call_not_seen')
  }
  const { mcpIdentity } = call
  // Claude's spelling, so the same MCP tool has one name for both agents.
  const name = mcpIdentity ? `mcp__${mcpIdentity.server}__${mcpIdentity.tool}` : call.name
  return plainToken(name) ?? unknown('unreadable_name')
}

function childOutcome(state: NativeChatSubagentBlock['state']): Known<TrajectoryOutcome> | null {
  switch (state) {
    case 'completed':
      return 'success'
    case 'failed':
      return 'failure'
    case 'stopped':
      return 'cancellation'
    case 'unverifiable':
      return unknown('unverifiable')
    default:
      return null
  }
}

/** Turns placed journal evidence into validated trajectory events. */
export class JournalEvents {
  readonly events: TrajectoryEvent[] = []
  private readonly session: string
  private readonly baseRevision: number
  private edits = 0

  constructor(
    private readonly input: JournalTrajectoryInput,
    private readonly addGap: (reason: JournalGapReason, count?: number) => void
  ) {
    this.session = input.scope.session
    this.baseRevision = (input.rewinds?.length ?? 0) * REVISIONS_PER_REWIND
  }

  launch({ key, stretch, item, origin }: JournalLaunch): void {
    if (stretch.agent === null || stretch.attempt === null) {
      return
    }
    this.add(
      {
        fact: ['launch', key],
        revision: item?.revision ?? 1,
        observedAt: item?.observedAt ?? null,
        agent: stretch.agent,
        attempt: stretch.attempt,
        turn: null,
        actor: { kind: 'host', id: null },
        span: this.token('launch', key),
        parentSpan: null
      },
      {
        type: 'launch',
        agent: stretch.agent,
        model: NOT_REPORTED,
        origin: 'parent' in origin ? { ...origin, at: NOT_REPORTED } : origin
      }
    )
  }

  item(item: AgentJournalRenderItem, evidence: JournalEvidence, stretch: PlacedStretch): void {
    switch (evidence.kind) {
      case 'turn':
        this.turn(item, evidence.turn, stretch)
        return
      case 'tool':
        this.tool(item, evidence.call, stretch)
        return
      case 'edits':
        this.turnChanges(item, evidence.changes, stretch)
        return
      case 'child':
        this.child(item, evidence.child, stretch)
        return
      case 'compaction': {
        const place = this.placeOf(item, stretch, 'compaction')
        const { outcome, tokensBefore, tokensAfter } = evidence
        this.add(place, {
          type: 'compaction',
          trigger: NOT_REPORTED,
          tokensBefore: count(tokensBefore),
          tokensAfter: count(tokensAfter),
          outcome
        })
        return
      }
      case 'answer':
        this.answer(item, evidence.action, stretch)
        return
      case 'gap':
        this.addGap(evidence.reason)
    }
  }

  private token(kind: string, ...parts: readonly string[]): string {
    return fingerprintToken(kind, this.session, ...parts)
  }

  private childAttempt(child: string): string {
    return this.token('attempt', 'child', child)
  }

  private turnToken(turnItemId: string): string {
    return this.token('turn', turnItemId)
  }

  /** A child's rows belong to its own attempt, whose turns no journal records. */
  private placeOf(
    item: AgentJournalRenderItem,
    stretch: PlacedStretch,
    fact: string,
    ...rest: readonly string[]
  ): EventPlace {
    const base = {
      fact: [fact, item.itemId, ...rest],
      span: this.token(fact, item.itemId, ...rest),
      revision: item.revision,
      observedAt: item.observedAt,
      agent: stretch.agent
    }
    if (item.agentId !== undefined) {
      return {
        ...base,
        attempt: this.childAttempt(item.agentId),
        turn: NOT_REPORTED,
        actor: { kind: 'subagent', id: this.token('child', item.agentId) },
        parentSpan: this.token('launch', 'child', item.agentId)
      }
    }
    const { turnScope } = item
    const turn =
      turnScope === undefined
        ? NOT_REPORTED
        : turnScope.kind === 'turn' && turnScope.turnItemId
          ? this.turnToken(turnScope.turnItemId)
          : null
    return {
      ...base,
      attempt: stretch.attempt,
      turn,
      actor: { kind: 'agent', id: stretch.agent },
      parentSpan: turn
    }
  }

  private turn(
    item: AgentJournalRenderItem,
    turn: AgentJournalTurnLifecycle,
    stretch: PlacedStretch
  ): void {
    if (turn.state === 'running') {
      return
    }
    const span = this.turnToken(item.itemId)
    const place = this.placeOf(item, stretch, 'turn')
    this.add(
      { ...place, turn: span, span, parentSpan: null },
      { type: 'settlement', target: 'turn', outcome: turnOutcome(turn) }
    )
    const used = turn.contextUsage?.used
    if (used?.kind !== 'estimate') {
      return
    }
    const { cacheCreationInputTokens, cacheReadInputTokens } = used.usage
    const usage = this.placeOf(item, stretch, 'last-response')
    this.add(
      { ...usage, turn: span, parentSpan: span, missing: ['earlier_responses'] },
      {
        type: 'usage',
        inference: usage.span,
        model: NOT_REPORTED,
        retryOf: NOT_REPORTED,
        charge: NOT_REPORTED,
        tokens: {
          input: count(contextTokensFromUsage(used.usage)),
          // Claude repeats one count on every block of a response, so it isn't the final one.
          output: unknown('response_unfinished'),
          cacheRead: cacheCount(cacheReadInputTokens),
          cacheWrite: cacheCount(cacheCreationInputTokens),
          reasoning: NOT_REPORTED
        },
        cost: NOT_REPORTED
      }
    )
  }

  private tool(
    item: AgentJournalRenderItem,
    call: AgentJournalToolCallItem,
    stretch: PlacedStretch
  ): void {
    // Saved transcripts are imported without the results of their calls.
    const isImported = parseAgentJournalItemKey(item.itemId)?.provider !== 'quirky'
    const place: EventPlace = {
      ...this.placeOf(item, stretch, 'tool'),
      basis: isImported ? 'imported' : 'observed'
    }
    const identity = {
      type: 'tool',
      call: place.span,
      name: toolName(call, stretch.agent)
    } as const
    const { span } = place
    this.add(
      { ...place, fact: ['tool-start', item.itemId], span },
      { ...identity, phase: 'started', retryOf: NOT_REPORTED }
    )
    if (call.state === 'running') {
      return
    }
    this.add(
      { ...place, fact: ['tool-end', item.itemId], span },
      {
        ...identity,
        phase: 'ended',
        outcome: isImported ? unknown('imported_without_result') : toolOutcome(call, stretch.agent),
        durationMs: count(call.durationMs)
      }
    )
  }

  private turnChanges(
    item: AgentJournalRenderItem,
    { files, source, toTree }: AgentJournalTurnChangesItem,
    stretch: PlacedStretch
  ): void {
    const room = Math.min(JOURNAL_TURN_FILE_LIMIT, JOURNAL_READ_EDIT_LIMIT - this.edits)
    if (files.length > room) {
      this.addGap('file_limit', files.length - room)
    }
    const tree = toTree === undefined ? null : plainToken(toTree)
    for (const file of files.slice(0, room)) {
      if (file.path.length > JOURNAL_ID_LIMIT) {
        this.addGap('unreadable_row')
        continue
      }
      this.edits += 1
      const place = this.placeOf(item, stretch, 'edit', file.path)
      this.add(
        {
          ...place,
          // Two workspace snapshots differ here. Someone else can have made the change.
          ...(source === 'git-tree'
            ? { actor: { kind: 'unknown', id: null }, missing: ['author'] }
            : {}),
          basis: 'inferred',
          snapshot: tree === null ? NOT_REPORTED : { id: tree, digest: null }
        },
        {
          type: 'edit',
          file: fingerprintToken('file', this.input.scope.project, file.path),
          change:
            source === 'edit-tools' && file.status === 'modified'
              ? unknown('new_or_modified')
              : EDIT_CHANGE[file.status],
          addedLines: count(file.added),
          removedLines: count(file.removed)
        }
      )
    }
  }

  private child(
    item: AgentJournalRenderItem,
    child: NativeChatSubagentBlock,
    stretch: PlacedStretch
  ): void {
    const run = child.run === undefined ? [] : [child.run]
    const own = this.placeOf(item, stretch, 'child-run', ...run)
    const place =
      child.parentId === undefined
        ? own
        : {
            ...own,
            attempt: this.childAttempt(child.parentId),
            turn: NOT_REPORTED,
            parentSpan: this.token('launch', 'child', child.parentId)
          }
    const { host, session, run: trajectoryRun } = this.input.scope
    const reference = (attempt: string) => ({ host, session, run: trajectoryRun, attempt })
    const attempt = this.childAttempt(child.id)
    const identity = { type: 'child', child: reference(attempt) } as const
    this.add(
      {
        ...place,
        fact: ['launch', 'child', child.id],
        attempt,
        turn: NOT_REPORTED,
        actor: { kind: 'subagent', id: this.token('child', child.id) },
        span: this.token('launch', 'child', child.id),
        parentSpan: null
      },
      {
        type: 'launch',
        agent: stretch.agent,
        model: NOT_REPORTED,
        origin: {
          kind: 'child',
          parent: reference(place.attempt),
          at: unknown('child_can_run_again')
        }
      }
    )
    this.add(
      { ...place, fact: ['child-start', item.itemId, ...run] },
      { ...identity, phase: 'started' }
    )
    const outcome = childOutcome(child.state)
    if (outcome !== null) {
      this.add(
        { ...place, fact: ['child-end', item.itemId, ...run] },
        { ...identity, phase: 'ended', outcome }
      )
    }
  }

  private answer(
    item: AgentJournalRenderItem,
    action: JournalAnswer,
    stretch: PlacedStretch
  ): void {
    const place = this.placeOf(item, stretch, 'answer')
    // The journal names the client that answered, not whether a person or a program used it.
    this.add({ ...place, actor: { kind: 'unknown', id: null } }, { type: 'intervention', action })
  }

  private add(place: EventPlace, body: TrajectoryBody): void {
    const { scope, epoch, producerVersion } = this.input
    if (place.revision >= REVISIONS_PER_REWIND) {
      this.addGap('unreadable_row')
      return
    }
    const missing = [
      ...(place.missing ?? []),
      ...Object.entries(body).flatMap(([field, value]) =>
        isTrajectoryUnknown(value)
          ? [field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)]
          : []
      )
    ]
    const read = readTrajectoryEvent({
      version: 1,
      id: this.token('event', ...place.fact),
      revision: this.baseRevision + place.revision,
      source: {
        id: 'agent-session-journal',
        epoch: scopeToken('epoch', epoch),
        sequence: unknown('journal_counts_rows')
      },
      observedAt: utcTime(place.observedAt),
      scope: {
        ...scope,
        objectiveRevision: NOT_REPORTED,
        attempt: place.attempt,
        branch: NOT_REPORTED,
        turn: place.turn
      },
      actor: place.actor,
      span: place.span,
      parentSpan: place.parentSpan,
      provenance: {
        producer: `quirky-${place.agent}-journal`,
        producerVersion:
          (producerVersion === undefined ? null : plainToken(producerVersion)) ?? NOT_REPORTED,
        basis: place.basis ?? 'observed'
      },
      snapshot: place.snapshot ?? NOT_REPORTED,
      coverage: { status: missing.length > 0 ? 'partial' : 'complete', missing },
      ...body
    } satisfies TrajectoryEvent)
    if (read.status === 'read') {
      this.events.push(read.event)
    } else {
      this.addGap('unreadable_row')
    }
  }
}
