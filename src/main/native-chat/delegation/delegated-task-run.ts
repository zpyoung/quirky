// One specialist from its reservation to its final card: what it needs before it starts, the limits it
// is held to while it runs, and what is taken from it once its program is gone.

import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  delegatedPeerKey,
  type DelegatedProposal,
  type DelegatedTaskGrant,
  type DelegatedTaskRequest,
  type DelegatedTool
} from '../../../shared/delegation/delegated-task'
import type {
  DelegationModelRef,
  DelegationRoutingContext,
  DelegationRoutingRecord
} from '../../../shared/delegation/delegation-model-routing'
import { MICROS_PER_USD } from '../../../shared/agent-session-spend'
import { patchBetweenTrees } from '../../fork-loops/loop-checkpoint-tree'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import type { DelegatedRun } from '../consult/consult-model'
import type { ConsultEngine } from '../consult/consult-runs'
import type { PeerTurnResult } from '../consult/peer-turn-result'
import { changedPaths, copyTree, takeProposal } from './delegated-copies'
import { delegatedTaskBrief, type ReviewSubject } from './delegated-task-brief'
import { delegatedTaskFolder, pathOutside, writeDelegatedTaskGuard } from './delegated-task-guard'
import type { DelegationLedger, LedgerRoot, TaskCost } from './delegation-ledger'

export type DelegationHostPorts = {
  engine: ConsultEngine
  journalDatabase: () => JournalHostDatabase
  /** The folder a chat's agent runs in; null when this host has none. */
  workspaceFolder: (sessionId: string) => Promise<string | null>
  /** The model a chat's agent runs now. */
  leadModel: (sessionId: string) => Promise<string | null>
  /** What a session has cost so far; null when nobody measured it. */
  sessionCost: (sessionId: string) => Promise<TaskCost | null>
  /** Whether the program of a session that was ended is proven gone. */
  hasExited: (sessionId: string) => Promise<boolean>
  /** The routing context for a lead's delegations: preferences, permitted models, shared budget.
   *  Null (or absent) keeps the plain pin-or-lead pick, exactly as before routing existed. */
  modelRouting?: (
    leadSessionId: string,
    leadAgent: string,
    leadModel: string | null
  ) => Promise<DelegationRoutingContext | null>
}

export type DelegatedTaskPlan = {
  id: string
  request: DelegatedTaskRequest
  tools: DelegatedTool[]
  /** The edit task a review assesses; null for the workspace. */
  subject: {
    id: string
    title: string
    proposal: DelegatedProposal
    /** The model that wrote the subject edit, when known: a reviewer may not be that model. */
    modelRef: DelegationModelRef | null
  } | null
  /** How this task's model was chosen, once routing has run. */
  routing?: DelegationRoutingRecord
}

export type DelegatedTaskContext = {
  ports: DelegationHostPorts
  ledger: DelegationLedger
  root: LedgerRoot
  workspace: string
  background: boolean
  /** The workspace as every task of the delegation starts from it, read once. */
  start: () => Promise<{ tree: string; head?: string }>
}

const COST_INTERVAL_MS = 2_000
/** How long a program may ignore a stop before it is ended. */
const IGNORED_STOP_MS = 15_000

export function budgetMicros({ budgetUsd }: Pick<DelegatedTaskRequest, 'budgetUsd'>): number {
  return Math.ceil(budgetUsd * MICROS_PER_USD)
}

export class DelegatedTaskRun implements DelegatedRun {
  readonly question: string
  readonly timeoutMs: number
  private readonly peerKey: string
  private readonly folder: string
  private base: string | null = null
  private copy: string | null = null
  private overBudget = false
  private timers: ReturnType<typeof setTimeout>[] = []

  constructor(
    private readonly context: DelegatedTaskContext,
    private readonly plan: DelegatedTaskPlan
  ) {
    this.question = plan.request.question
    this.timeoutMs = plan.request.minutes * 60_000
    this.peerKey = delegatedPeerKey(plan.id)
    this.folder = delegatedTaskFolder(context.ports.engine.ports.stateDirectory(), {
      delegationId: context.root.id,
      taskId: plan.id
    })
  }

  async prepare(): Promise<DelegatedTaskGrant> {
    const { context, plan } = this
    const { kind, title, paths } = plan.request
    await mkdir(this.folder, { recursive: true, mode: 0o700 })
    if (kind === 'edit' || plan.subject) {
      this.base = plan.subject?.proposal.tree ?? (await context.start()).tree
      this.copy = await copyTree(context.workspace, this.base, this.folder)
      const outside = await pathOutside(this.copy, paths)
      if (outside !== undefined) {
        throw new Error(`${outside} leads out of the copy it works in.`)
      }
    }
    await writeDelegatedTaskGuard(this.folder, {
      root: this.copy ?? context.workspace,
      paths,
      tools: plan.tools,
      budgetMicros: budgetMicros(plan.request)
    })
    context.ledger.dispatch(context.root, plan.id)
    return {
      taskId: plan.id,
      delegationId: context.root.id,
      kind,
      title,
      tools: plan.tools,
      paths,
      directory: this.copy,
      deadlineAt: this.now() + this.timeoutMs,
      budgetMicros: budgetMicros(plan.request),
      background: context.background,
      reviews: plan.subject?.id ?? null,
      ...(plan.routing ? { routing: plan.routing } : {})
    }
  }

  async brief(): Promise<string> {
    const { request, tools } = this.plan
    return delegatedTaskBrief(request, {
      tools,
      subject: request.kind === 'review' ? await this.reviewSubject() : null
    })
  }

  private async reviewSubject(): Promise<ReviewSubject | null> {
    const { context, plan } = this
    const { subject } = plan
    const start = subject
      ? { tree: subject.proposal.tree, head: subject.proposal.base }
      : // a folder without Git has no changes to show; the reviewer still reads its files
        await context.start().catch(() => null)
    if (!start?.head) {
      return null
    }
    const files = await changedPaths(context.workspace, start.head, start.tree)
    return {
      title: subject?.title ?? null,
      files,
      patch: await patchBetweenTrees(context.workspace, start.head, start.tree, files)
    }
  }

  started(sessionId: string): void {
    const { context, plan } = this
    this.safely('recorded as running', () =>
      context.ledger.working(context.root, plan.id, sessionId)
    )
    const run = context.ports.engine.consults.get(context.root.id)?.runs.get(this.peerKey)
    const endLater = (ms: number): void => {
      this.timers.push(setTimeout(() => void this.endProgram(sessionId), ms))
    }
    endLater(this.timeoutMs + IGNORED_STOP_MS)
    run?.stop?.signal.addEventListener('abort', () => endLater(IGNORED_STOP_MS), { once: true })
    const limit = budgetMicros(plan.request)
    const watchCost = (): void => {
      this.timers.push(
        setTimeout(() => {
          void this.costOf(sessionId).then((spent) => {
            if (this.timers.length === 0) {
              return
            }
            if (spent !== null && spent.micros > limit) {
              this.overBudget = true
              run?.stop?.abort()
              return
            }
            watchCost()
          })
        }, COST_INTERVAL_MS)
      )
    }
    watchCost()
  }

  async finished(sessionId: string | null, reported: PeerTurnResult): Promise<PeerTurnResult> {
    const { context, plan } = this
    this.timers.forEach(clearTimeout)
    this.timers = []
    const cost = sessionId === null ? null : await this.costOf(sessionId)
    const exited = sessionId === null ? null : await this.endProgram(sessionId)
    const proposal =
      sessionId === null || !exited
        ? null
        : await this.takeChanges(sessionId).catch((error: unknown) => {
            this.warn('the changes of a delegated edit could not be taken', error)
            return null
          })
    if (exited !== false) {
      await this.removeWork()
    }
    this.safely('settled', () =>
      context.ledger.ended(context.root, plan.id, {
        outcome:
          reported.state === 'replied'
            ? 'succeeded'
            : reported.failure.reason === 'stopped'
              ? 'cancelled'
              : 'failed',
        proof: sessionId === null ? 'not-sent' : exited ? 'exited' : null,
        cost
      })
    )
    return this.told(reported, cost, proposal)
  }

  /** The result as its card says it: what the host saw, not only what the agent claims. */
  private told(
    result: PeerTurnResult,
    cost: TaskCost | null,
    proposal: DelegatedProposal | null
  ): PeerTurnResult {
    const usage =
      result.usage && cost
        ? {
            ...result.usage,
            costUsd: cost.micros / MICROS_PER_USD,
            costQuality: cost.quality === 'reported' ? undefined : ('estimated' as const)
          }
        : result.usage
    const evidence = !proposal
      ? ''
      : proposal.patch === null
        ? '\n\nQuirky found no changed files.'
        : `\n\nQuirky took these changes: ${proposal.files.join(', ')}\nPatch: ${proposal.patch}`
    if (result.state === 'replied') {
      return { ...result, usage, reply: `${result.reply}${evidence}` }
    }
    const failure = this.overBudget
      ? {
          ...result.failure,
          detail: `Stopped at its budget of $${this.plan.request.budgetUsd}.`
        }
      : result.failure
    return result.state === 'incomplete'
      ? { ...result, usage, failure, reply: `${result.reply}${evidence}` }
      : { ...result, usage, failure }
  }

  private async takeChanges(sessionId: string): Promise<DelegatedProposal | null> {
    const { context, plan, base, copy } = this
    if (plan.request.kind !== 'edit' || base === null || copy === null) {
      return null
    }
    const proposal = await takeProposal(context.workspace, {
      base,
      copy,
      patchFile: `${this.folder}.patch`
    })
    await context.ports.engine.ports.store.updatePeerOf(sessionId, (peerOf) =>
      peerOf.task ? { ...peerOf, task: { ...peerOf.task, proposal } } : peerOf
    )
    return proposal
  }

  /** The copy and the guard; the patch stays for the lead. */
  private async removeWork(): Promise<void> {
    await rm(join(this.folder), { recursive: true, force: true }).catch((error: unknown) =>
      this.warn('the copy of a delegated task could not be removed', error)
    )
  }

  private async endProgram(sessionId: string): Promise<boolean> {
    const { engine, hasExited } = this.context.ports
    await engine.registry
      .retire(sessionId)
      .catch((error: unknown) => this.warn('a delegated task could not be ended', error))
    return hasExited(sessionId)
  }

  private costOf(sessionId: string): Promise<TaskCost | null> {
    return this.context.ports.sessionCost(sessionId).catch(() => null)
  }

  private now(): number {
    return this.context.ports.engine.ports.now()
  }

  private safely(what: string, write: () => void): void {
    try {
      write()
    } catch (error) {
      this.warn(`a delegated task could not be ${what}`, error)
    }
  }

  private warn(message: string, error: unknown): void {
    this.context.ports.engine.ports.logger.warn(message, {
      scope: 'delegation',
      consultId: this.context.root.id,
      peerKey: this.peerKey,
      error
    })
  }
}
