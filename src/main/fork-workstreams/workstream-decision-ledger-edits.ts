import { randomUUID } from 'node:crypto'
import type {
  Decision,
  StandingRule,
  StandingRuleAuthor
} from '../../shared/fork-workstreams/workstream-decision-types'
import type {
  Workstream,
  WorkstreamRuleAddParams
} from '../../shared/fork-workstreams/workstream-types'
import type { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import type { DecisionAsks, DecisionAskDeps } from './workstream-decision-asks'
import { findDecision, invalidArgument, oneLine } from './workstream-decision-records'
import { workstreamError } from './workstream-escalation-port'

export type RuleEditHost = {
  mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
  now(): string
}

function ruleNotFound(ruleId: string): PublicRpcError {
  return workstreamError('rule_not_found', 'That rule does not exist.', { ruleId })
}

/** Adds a standing rule, citing a decision it came from when given. */
export async function addStandingRule(
  host: RuleEditHost,
  workstreamId: string,
  createdBy: StandingRuleAuthor,
  params: WorkstreamRuleAddParams
): Promise<StandingRule> {
  const text = params.text.trim()
  if (!text) {
    throw invalidArgument('A rule needs some text.')
  }
  const rule: StandingRule = {
    id: `rule_${randomUUID()}`,
    text,
    createdBy,
    fromDecisionId: params.fromDecisionId ?? null,
    createdAt: host.now(),
    removedAt: null
  }
  await host.mutate(workstreamId, (draft) => {
    if (params.fromDecisionId !== undefined) {
      findDecision(draft, params.fromDecisionId)
    }
    draft.rules = [...(draft.rules ?? []), rule]
    draft.activity.push({
      at: host.now(),
      kind: 'rule-changed',
      summary: `Rule added: ${oneLine(text)}`,
      subject: rule.id
    })
  })
  return rule
}

/** Marks a rule removed, keeping it for the record, and returns it as it stood. */
export async function removeStandingRule(
  host: RuleEditHost,
  workstreamId: string,
  ruleId: string
): Promise<StandingRule> {
  const outcome: { rule: StandingRule | null } = { rule: null }
  await host.mutate(workstreamId, (draft) => {
    const rule = (draft.rules ?? []).find((candidate) => candidate.id === ruleId)
    if (!rule) {
      throw ruleNotFound(ruleId)
    }
    rule.removedAt ??= host.now()
    outcome.rule = { ...rule }
    draft.activity.push({
      at: host.now(),
      kind: 'rule-changed',
      summary: `Rule removed: ${oneLine(rule.text)}`,
      subject: rule.id
    })
  })
  const { rule } = outcome
  if (rule === null) {
    throw ruleNotFound(ruleId)
  }
  return rule
}

const WITHDRAWN_BY_WORKER = 'Withdrawn: the worker resolved it'

/**
 * Settles every decision in `draft` matching `predicate` (that isn't already settled) as withdrawn
 * by the liaison, retiring it so it can never serve as a precedent, and returning the ask/batch
 * metadata to clean up after commit.
 */
export function withdrawDecisionsInDraft(
  draft: Workstream,
  predicate: (d: Decision) => boolean,
  text: string,
  at: string
): { decisionId: string; askId: string | null; batchId: string | null }[] {
  const withdrawn: { decisionId: string; askId: string | null; batchId: string | null }[] = []
  const reason = text.startsWith('Withdrawn:') ? text.slice('Withdrawn:'.length).trim() : text
  for (const decision of (draft.decisions ?? []).filter(
    (candidate) => candidate.state !== 'settled' && predicate(candidate)
  )) {
    withdrawn.push({ decisionId: decision.id, askId: decision.askId, batchId: decision.batchId })
    decision.state = 'settled'
    decision.askId = null
    decision.retired = true
    decision.settlement = {
      by: 'liaison',
      optionId: null,
      text,
      precedentId: null,
      reopened: false,
      at,
      withdrawn: true
    }
    decision.updatedAt = at
    draft.activity.push({
      at,
      kind: 'decision-settled',
      summary: `Decision ${decision.number} withdrawn: ${oneLine(reason)}`,
      subject: decision.id
    })
  }
  return withdrawn
}

/**
 * Ends the decisions a worker filed once the worker no longer needs an answer, because it resolved
 * its own request or ended. A withdrawn decision is settled with a liaison settlement that reads
 * `Withdrawn: ...`, so the audit history stays and it can never serve as a precedent, which needs a
 * user settlement. Its ask is cancelled and its notice dismissed; no wake follows.
 */
export class WorkerDecisionWithdrawals {
  private readonly workers = new Set<string>()
  private readonly filings = new Map<string, Set<Promise<void>>>()

  constructor(
    private readonly deps: Pick<DecisionAskDeps, 'workstreams' | 'now'>,
    private readonly asks: DecisionAsks
  ) {}

  /** Remembers a worker with a decision in the ledger, so the many worker events that file none cost nothing. */
  watch(workerSessionId: string | undefined): void {
    if (workerSessionId !== undefined) {
      this.workers.add(workerSessionId)
    }
  }

  /** Watches the worker and holds its withdrawal until this filing has committed, so a decision queued behind a lock is still withdrawn. */
  hold(workerSessionId: string | undefined, filing: Promise<unknown>): void {
    if (workerSessionId === undefined) {
      return
    }
    this.workers.add(workerSessionId)
    const pending = this.filings.get(workerSessionId) ?? new Set<Promise<void>>()
    this.filings.set(workerSessionId, pending)
    const done: Promise<void> = filing.then(
      () => undefined,
      () => undefined
    )
    pending.add(done)
    void done.then(() => {
      pending.delete(done)
      if (pending.size === 0 && this.filings.get(workerSessionId) === pending) {
        this.filings.delete(workerSessionId)
      }
    })
  }

  watchUnfinished(workstream: Workstream): void {
    for (const decision of workstream.decisions ?? []) {
      if (decision.state !== 'settled') {
        this.watch(decision.source.workerSessionId ?? undefined)
      }
    }
  }

  async withdraw(workerSessionId: string, requestId?: string): Promise<void> {
    if (!this.workers.delete(workerSessionId)) {
      return
    }
    const unfinished = (decision: Decision): boolean =>
      decision.state !== 'settled' &&
      decision.source.workerSessionId === workerSessionId &&
      (requestId === undefined || decision.source.requestId === requestId)
    try {
      await Promise.all(this.filings.get(workerSessionId) ?? new Set<Promise<void>>())
      for (const workstreamId of await this.deps.workstreams.activeIds()) {
        const { workstream } = this.deps.workstreams.get(workstreamId)
        if ((workstream.decisions ?? []).some(unfinished)) {
          await this.settleAsWithdrawn(workstreamId, unfinished)
        }
      }
    } catch (error) {
      this.workers.add(workerSessionId)
      throw error
    }
  }

  private async settleAsWithdrawn(
    workstreamId: string,
    unfinished: (decision: Decision) => boolean
  ): Promise<void> {
    let withdrawn: { decisionId: string; askId: string | null; batchId: string | null }[] = []
    const at = new Date(this.deps.now()).toISOString()
    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      withdrawn = withdrawDecisionsInDraft(draft, unfinished, WITHDRAWN_BY_WORKER, at)
    })
    for (const gone of withdrawn) {
      if (gone.askId !== null) {
        this.asks.withdraw(gone.askId)
      }
      this.asks.retireNotice(updated, workstreamId, gone)
    }
  }
}
