import type { IssueWriteScope } from '../issue-store'
import type { PipelineLibraryEntry } from './pipeline-selection'
import type { IssueActor, IssueRecord } from '../issue-types'
import type {
  ContinuingWork,
  PinnedPlan,
  StepResource,
  WorkflowLineage,
  WorkflowOrigin
} from './workflow-run-types'

/** The names the engine chose before any effect, so a repeated launch reuses them. */
export type LaunchIntent = {
  worktreeName: string | null
  branchName: string | null
  title: string
}

export type LaunchResult =
  | { status: 'started'; resource: StepResource }
  /** Proven: nothing was created. */
  | { status: 'refused'; code: string; reason: string }

export type WorkStatus =
  | { state: 'running'; attention: string | null }
  | { state: 'done'; prUrl: string | null }
  | { state: 'failed'; reason: string }
  | { state: 'gone' }

/** `attempt` is the number stored on the resource; it tells a Retry from a restart. */
export type FoundWork =
  | { state: 'none' }
  | { state: 'incomplete'; resource: StepResource; attempt: number }
  | { state: 'live'; resource: StepResource; attempt: number }
  | { state: 'ended'; resource: StepResource; attempt: number; status: WorkStatus }
  | { state: 'unknown'; reason: string }

/**
 * One launcher per start-work action. `launch` and `resume` are idempotent on the step key and
 * attempt, and `refused` is returned only by checks that run before the first effect.
 */
export type StartWorkLauncher = {
  find(stepKey: string): Promise<FoundWork>
  /** A provider can commit the operation before it publishes the step index. */
  recover?(origin: WorkflowOrigin, plan: PinnedPlan): Promise<LaunchResult>
  launch(
    plan: PinnedPlan,
    origin: WorkflowOrigin,
    issue: IssueRecord,
    intent: LaunchIntent
  ): Promise<LaunchResult>
  resume(resource: StepResource, plan: PinnedPlan, origin: WorkflowOrigin): Promise<LaunchResult>
  status(resource: StepResource): Promise<WorkStatus>
  describe(resource: StepResource): ContinuingWork
}

export type ReviewIdentity = { provider: 'github' | 'gitlab'; repo: string; number: number }

export type ReviewProbeResult =
  | {
      state: 'open' | 'draft' | 'merged' | 'closed'
      identity: ReviewIdentity
      headSha: string | null
    }
  | { state: 'none' }
  | { state: 'unknown'; reason: string }

export type ReviewProbe = {
  byBranch(input: {
    repoId: string
    branch: string
    headCommit: string | null
    known?: ReviewIdentity | null
  }): Promise<ReviewProbeResult>
  byUrl(prUrl: string): Promise<ReviewProbeResult>
  containedInBase(input: {
    repoId: string
    commit: string
    baseRef: string
  }): Promise<'yes' | 'no' | 'unknown'>
  /** The ref of the branch the repo's new work starts from, or null when the host can't name it. */
  defaultBase(input: { repoId: string }): Promise<string | null>
  branchHead(input: {
    repoId: string
    branch: string
  }): Promise<{ head: string } | 'missing' | 'unknown'>
}

export type AttentionSubject =
  | { kind: 'offer'; offerId: string }
  | { kind: 'revision'; workflowUid: string; rev: number; contentHash: string }

/** Writes notices to the current issue transaction. Only the fenced job sends them. */
export type AttentionPort = {
  request(input: {
    subject: AttentionSubject
    title: string
    text: string
    projectLabel: string
    issueId: string | null
  }): void
  resolve(
    subject: AttentionSubject,
    outcome: 'approved' | 'dismissed' | 'superseded' | 'ended'
  ): void
  notify(input: {
    title: string
    body: string
    to: ('desktop' | 'mobile')[]
    attentionKey?: string
  }): void
}

/** What plan resolution and the branch guard need to know about the host. */
export type PlanningPort = {
  /** A display label for the repo, or null when the repo is not available on this host. */
  repoLabel(repoId: string): Promise<string | null>
  /** The live worktree's base when one is given and still exists, else the repo default. */
  baseRefFor(input: { repoId: string; worktreeId: string | null }): Promise<string | null>
  defaultOrchestrator(): { agent: string | null; model: string | null }
  workstream(id: string): Promise<{ id: string; name: string; archived: boolean } | null>
  bot(id: string): Promise<{ id: string; name: string } | null>
  /** The prefix of every branch the engine asks a launcher to create. */
  branchPrefix(): string
}

export type WorkflowRuntimePorts = {
  worktreeRun: StartWorkLauncher | null
  newWorkstream: StartWorkLauncher | null
  feedWorkstream: StartWorkLauncher | null
  /** Null under `quirky serve`. */
  handToBot: StartWorkLauncher | null
  review: ReviewProbe
  attention(scope: IssueWriteScope): AttentionPort
  planning: PlanningPort
  lineageForActor(actor: IssueActor): Promise<WorkflowLineage | null>
  pipelines: {
    get(id: string): Promise<PipelineLibraryEntry>
    list(): Promise<PipelineLibraryEntry[]>
    onChanged(listener: () => void): () => void
  }
}
