// Writes the `visual` journal items an agent opens with `quirky view`. One item per view, revised
// in place: a revision carries the next `version`, so the newest revision wins and `version` only
// increases. The host writes them outside any provider event, so they work for every agent.
//
// Every revision reads the item at its own place in the journal's write queue, so two concurrent
// patches of one view apply one after the other instead of both starting from the same version. A
// view with an `interaction` also needs the version its producer read, so a delayed revision cannot
// replace newer choices.

import { randomUUID } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity,
  type AgentJournalRenderItem,
  type AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import type { AgentJournalVisualItem } from '../../../shared/agent-session-journal-v1-items'
import { viewInteractionState } from '../../../shared/view-spec/view-interaction-record'
import type { ViewInteractionState } from '../../../shared/view-spec/view-interaction-types'
import {
  checkStoredViewSpec,
  joinStoredViewSpec,
  splitViewSpec
} from '../../../shared/view-spec/stored-view-spec'
import {
  applyViewPatch,
  parseViewPatch,
  validateViewSpec,
  ViewPatchError
} from '../../../shared/view-spec/view-spec-validation'
import type { ViewSpec } from '../../../shared/view-spec/view-spec-types'
import { journalPayload } from '../agent-session-journal/journal-payload-bounds'
import type { JournalItemAppendOptions } from '../agent-session-journal/journal-store-contracts'
import type { JournalResolvedItem } from '../agent-session-journal/journal-item-appender'
import type { JournalOperationReceipt } from '../agent-session-journal/journal-row-writer'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'

/** The part of a journal the visual writer reads and writes. */
export type VisualJournal = {
  itemBody(itemId: string): AgentJournalItemBody | null
  item(itemId: string): Pick<AgentJournalRenderItem, 'turnScope'> | null
  runningTurn(): { item: { itemId: string } } | null
  appendItem(
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: JournalItemAppendOptions,
    receipt?: JournalOperationReceipt
  ): Promise<unknown>
  appendResolvedItem(
    resolve: () => JournalResolvedItem | null,
    options: JournalItemAppendOptions,
    receipt?: JournalOperationReceipt
  ): Promise<unknown>
}

/** Where a view stands after a write or a refusal. `status` is null when it asks for nothing. */
export type VisualStanding = {
  viewId: string
  version: number
  closed: boolean
  status: ViewInteractionState['status'] | null
}

export type VisualRefusal =
  | { ok: false; reason: 'invalid-spec'; errors: string[] }
  | { ok: false; reason: 'not-found' | 'unwritable' }
  | {
      ok: false
      reason:
        | 'closed'
        | 'answered'
        | 'not-interactive'
        | 'version-required'
        | 'stale-version'
        | 'spec-unavailable'
      view: VisualStanding
    }

export type VisualWriteResult = { ok: true; view: VisualStanding } | VisualRefusal
export type VisualReadResult = { ok: true; view: VisualStanding; spec: unknown } | VisualRefusal

export type VisualOpenInput = { spec: unknown; title?: string; placement?: 'inline' | 'pane' }
export type VisualViewInput = { viewId: string; expectedVersion?: number }
export type VisualUpdateInput = VisualViewInput & { spec: unknown }
export type VisualPatchInput = VisualViewInput & { patch: unknown }

/** The operation a write belongs to. */
export type VisualWriteOperation = {
  /** Committed with the row the write appends. */
  receipt?: JournalOperationReceipt
  /** Throws when the operation has already run. Called at the write's own place in the queue, so a
   *  retry racing its first attempt is replayed rather than judged stale against its own result. */
  assertNew?: () => void
}

export type StructuredAgentSessionVisualsDeps = {
  /** The fence a host-written row is stamped with. */
  fence: (sessionId: string) => number
  /** False when this process may not write the journal. */
  canWrite?: () => boolean
  newViewId?: () => string
}

export function visualIdentity(viewId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `visual:${viewId}` }
}

type VisualBody = AgentJournalVisualItem
type VisualRevision = { ok: true; body: VisualBody | null } | VisualRefusal

export class StructuredAgentSessionVisuals {
  constructor(private readonly deps: StructuredAgentSessionVisualsDeps) {}

  async open(
    sessionId: string,
    journal: VisualJournal,
    input: VisualOpenInput,
    operation: VisualWriteOperation = {}
  ): Promise<VisualWriteResult> {
    const checked = checkShownSpec(input.spec, input.title)
    if (!checked.ok) {
      return checked
    }
    if (!this.canWrite()) {
      return { ok: false, reason: 'unwritable' }
    }
    const viewId = this.deps.newViewId?.() ?? randomUUID()
    const body = visualBody({
      viewId,
      version: 1,
      placement: input.placement ?? 'inline',
      spec: checked.spec,
      ...(input.title ? { title: input.title } : {})
    })
    await journal.appendItem(
      visualIdentity(viewId),
      body,
      { fence: this.deps.fence(sessionId), turnScope: runningTurnScope(journal) },
      operation.receipt
    )
    return { ok: true, view: visualStanding(body) }
  }

  async update(
    sessionId: string,
    journal: VisualJournal,
    input: VisualUpdateInput,
    operation?: VisualWriteOperation
  ): Promise<VisualWriteResult> {
    const checked = checkShownSpec(input.spec)
    if (!checked.ok) {
      return checked
    }
    return this.revise(
      sessionId,
      journal,
      input,
      (current) => revisionRefusal(current, input) ?? nextRevision(current, checked.spec),
      operation
    )
  }

  async patch(
    sessionId: string,
    journal: VisualJournal,
    input: VisualPatchInput,
    operation?: VisualWriteOperation
  ): Promise<VisualWriteResult> {
    const parsed = parseViewPatch(input.patch)
    if (!parsed.ok) {
      return { ok: false, reason: 'invalid-spec', errors: parsed.errors }
    }
    return this.revise(
      sessionId,
      journal,
      input,
      (current) => {
        const refused = revisionRefusal(current, input)
        if (refused) {
          return refused
        }
        const stored = checkStoredViewSpec(storedContent(current), current.interaction)
        if (!stored.ok) {
          return { ok: false, reason: 'spec-unavailable', view: visualStanding(current) }
        }
        let patched: ViewSpec
        try {
          patched = applyViewPatch(stored.spec, parsed.patch)
        } catch (error) {
          if (error instanceof ViewPatchError) {
            return {
              ok: false,
              reason: 'invalid-spec',
              errors: error.errors.map((each) => `${each.path}: ${each.message}`)
            }
          }
          throw error
        }
        return nextRevision(current, patched)
      },
      operation
    )
  }

  /** Closing a closed view succeeds without writing again, whatever version the caller read. */
  close(
    sessionId: string,
    journal: VisualJournal,
    input: VisualViewInput,
    operation?: VisualWriteOperation
  ): Promise<VisualWriteResult> {
    return this.revise(
      sessionId,
      journal,
      input,
      (current) =>
        current.closed === true
          ? { ok: true, body: null }
          : (revisionRefusal(current, input) ?? {
              ok: true,
              body: { ...current, version: current.version + 1, closed: true }
            }),
      operation
    )
  }

  read(journal: VisualJournal, input: Pick<VisualViewInput, 'viewId'>): VisualReadResult {
    const current = journal.itemBody(agentJournalItemKey(visualIdentity(input.viewId)))
    if (!isVisual(current)) {
      return { ok: false, reason: 'not-found' }
    }
    const view = visualStanding(current)
    const content = storedContent(current)
    return content === undefined
      ? { ok: false, reason: 'spec-unavailable', view }
      : { ok: true, view, spec: joinStoredViewSpec(content, current.interaction) }
  }

  /** Writes what `next` makes of the view as it stands at this write's place in the queue. */
  private async revise(
    sessionId: string,
    journal: VisualJournal,
    { viewId }: Pick<VisualViewInput, 'viewId'>,
    next: (current: VisualBody) => VisualRevision,
    operation: VisualWriteOperation = {}
  ): Promise<VisualWriteResult> {
    const itemId = agentJournalItemKey(visualIdentity(viewId))
    if (!isVisual(journal.itemBody(itemId))) {
      return { ok: false, reason: 'not-found' }
    }
    if (!this.canWrite()) {
      return { ok: false, reason: 'unwritable' }
    }
    let outcome: VisualWriteResult = { ok: false, reason: 'not-found' }
    await journal.appendResolvedItem(
      () => {
        operation.assertNew?.()
        const current = journal.itemBody(itemId)
        if (!isVisual(current)) {
          outcome = { ok: false, reason: 'not-found' }
          return null
        }
        const revised = next(current)
        outcome = revised.ok ? { ok: true, view: visualStanding(revised.body ?? current) } : revised
        return revised.ok && revised.body
          ? { identity: visualIdentity(viewId), body: revised.body }
          : null
      },
      {
        fence: this.deps.fence(sessionId),
        turnScope: journal.item(itemId)?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
      },
      operation.receipt
    )
    return outcome
  }

  private canWrite(): boolean {
    return this.deps.canWrite?.() !== false
  }
}

function isVisual(body: AgentJournalItemBody | null): body is VisualBody {
  return body?.kind === 'visual'
}

export function visualStanding(body: VisualBody): VisualStanding {
  return {
    viewId: body.viewId,
    version: body.version,
    closed: body.closed === true,
    status: viewInteractionState(body)?.status ?? null
  }
}

/** A spec checked under both titles it can be shown with: the credential rules read the title, and
 *  a caller's `title` replaces the spec's own. */
function checkShownSpec(
  raw: unknown,
  title?: string
): { ok: true; spec: ViewSpec } | Extract<VisualRefusal, { reason: 'invalid-spec' }> {
  const checked = validateViewSpec(raw, { interaction: true })
  if (!checked.ok) {
    return { ok: false, reason: 'invalid-spec', errors: checked.errors }
  }
  if (checked.spec.interaction && title !== undefined) {
    const titled = validateViewSpec({ ...checked.spec, title }, { interaction: true })
    if (!titled.ok) {
      return { ok: false, reason: 'invalid-spec', errors: titled.errors }
    }
  }
  return checked
}

/** Why `current` takes no revision from this caller, whatever the revision says. */
function revisionRefusal(
  current: VisualBody,
  { expectedVersion }: Pick<VisualViewInput, 'expectedVersion'>
): VisualRefusal | null {
  const view = visualStanding(current)
  if (view.status === 'answered') {
    return { ok: false, reason: 'answered', view }
  }
  if (view.closed) {
    return { ok: false, reason: 'closed', view }
  }
  if (expectedVersion === undefined) {
    return current.interaction === undefined
      ? null
      : { ok: false, reason: 'version-required', view }
  }
  return expectedVersion === current.version ? null : { ok: false, reason: 'stale-version', view }
}

/** `raw` as the next version of `current`. A view keeps the kind it was opened with: a passive one
 *  never starts asking, and a decision is withdrawn by closing it. */
function nextRevision(current: VisualBody, raw: unknown): VisualRevision {
  const checked = checkShownSpec(raw, current.title)
  if (!checked.ok) {
    return checked
  }
  const view = visualStanding(current)
  if (current.interaction !== undefined && view.status === null) {
    // a newer build's interaction may hold an answer that a rewrite here would drop
    return { ok: false, reason: 'spec-unavailable', view }
  }
  if (checked.spec.interaction && view.status === null) {
    return { ok: false, reason: 'not-interactive', view }
  }
  if (!checked.spec.interaction && view.status !== null) {
    return {
      ok: false,
      reason: 'invalid-spec',
      errors: ['interaction: must stay on an interactive view; close the view to withdraw it']
    }
  }
  return {
    ok: true,
    body: visualBody({
      viewId: current.viewId,
      version: current.version + 1,
      placement: current.placement,
      spec: checked.spec,
      ...(current.title ? { title: current.title } : {})
    })
  }
}

function visualBody(input: {
  viewId: string
  version: number
  placement: 'inline' | 'pane'
  spec: ViewSpec
  title?: string
}): VisualBody {
  const { content, interaction } = splitViewSpec(input.spec)
  return {
    kind: 'visual',
    viewId: input.viewId,
    version: input.version,
    placement: input.placement,
    spec: journalPayload(JSON.stringify(content)),
    ...(input.title ? { title: input.title } : {}),
    ...(interaction ? { interaction } : {})
  }
}

/** The parsed payload of a stored view, or undefined when it was cut or is not JSON. */
function storedContent(body: VisualBody): unknown {
  if (body.spec.truncated) {
    return undefined
  }
  try {
    return JSON.parse(body.spec.head)
  } catch {
    return undefined
  }
}

/** A visual opened mid-turn belongs to that turn, so its chip sits beside the turn's work. */
function runningTurnScope(journal: VisualJournal): AgentJournalTurnScope {
  const running = journal.runningTurn()
  return running ? { kind: 'turn', turnItemId: running.item.itemId } : AGENT_JOURNAL_THREAD_SCOPE
}

/** The writer a host runs: rows are stamped with the conversation's current fence. */
export function createHostVisuals(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store'>
): StructuredAgentSessionVisuals {
  return new StructuredAgentSessionVisuals({
    fence: (sessionId) => structuredAgentSessionConversationFence(deps().store, sessionId),
    canWrite: () => !deps().store.readOnly
  })
}
