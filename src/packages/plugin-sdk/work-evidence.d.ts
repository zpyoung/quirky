import type { VerificationStatus } from './check-results.js'
import type { TraceAttemptFactsWire } from './trace-patterns.js'
import type { Known } from './trajectory.js'

export type WorkInput = {
  kind: string
  /** Names the exact contents. Null when they couldn't be read. */
  id: string | null
}

/** What the agent claimed by ending a turn, and how each check stood on `input` then. */
export type WorkClaim = {
  id: string
  at: number
  input: WorkInput
  requirementRevision: string | null
  standings: { check: string; status: VerificationStatus; reason: string | null }[]
  /** What changed since, oldest first. `input` is what was judged then, not what was claimed on. */
  updates: {
    check: string
    status: VerificationStatus
    reason: string | null
    at: number
    input: Known<WorkInput>
  }[]
}

export type WorkSpend = {
  /** One entry for each currency and basis, so a charge can always be told from an estimate. */
  prices: {
    currency: string
    micros: number
    basis: 'charge' | 'estimate'
    /** The table and version behind an estimate, or null. */
    table: string | null
  }[]
  requests: number
  /** Requests without a price. The sums are too low by an unknown amount. */
  unpriced: number
}

export type WorkTrace =
  | {
      /** `partial`: some of the attempt is not in it, so `spend` can be too low. A specialist that a
       *  chat delegated to has no events of its own: `spend` is what its agent reported, by turn. */
      state: 'recorded' | 'partial'
      /** Where Observe has the events. Drop all of this when the collection is erased. */
      collection: string
      run: string
      attempt: string
      events: number
      /** Events that Observe refused or never got, of the whole collection. */
      lost: number
      /** Drop all of this at that time, also when the host can't be asked. */
      retainUntil: number
      spend: WorkSpend
      interventions: Known<number>
      /** Recurring-pattern facts derived from this attempt events; absent when none were readable. */
      facts?: TraceAttemptFactsWire
    }
  /** `off`: Observe isn't on. `not-shared`: the grant doesn't name this plugin. `missing`: it has no
   *  event of this attempt. `unavailable`: it couldn't be read. */
  | { state: 'off' | 'not-shared' | 'missing' | 'expired' | 'unavailable' }

export type WorkAttempt = {
  id: string
  /** A chat can go on with another agent. */
  agent: string
  startedAt: Known<number>
  origin: 'new' | 'adopted' | 'fork' | 'replacement' | 'unknown'
  /** The attempt it went on from. */
  parent: string | null
  end: Known<
    | 'open'
    | 'stopped'
    | 'interrupted'
    | 'replaced'
    | 'completed'
    | 'failed'
    | 'timed-out'
    | 'canceled'
    | 'unavailable'
  >
  /** One of the record's `configurations`. */
  configuration: Known<string>
  trace: WorkTrace
  /** What its runner reported. The spend of a chat is in its trace instead. */
  spend: Known<WorkSpend>
}

export type WorkConfiguration = {
  id: string
  harness: string
  version: string | null
  engineVersion: string | null
  platform: string | null
  /** The harness modules that were running. */
  modules: string[]
}

export type WorkPullRequest = {
  provider: 'github' | 'gitlab'
  url: string
  /** What CI finally said about each commit that the chat watched. */
  checks: { commit: string; verdict: 'passed' | 'failed' | 'cancelled' }[]
}

/** The work of one chat, or of one attempt at a benchmark task. It has no title, message, prompt,
 *  command or file name. A worktree's ID says where it is on its host, as in every other contract. */
export type WorkEvidenceRecord = {
  version: 1
  id: string
  source: 'chat' | 'benchmark'
  /** Never changes for one `id`. */
  run: {
    sessionId: string | null
    workspaceId: string | null
    workspaceKind: 'git-worktree' | 'folder' | null
    createdAt: Known<number>
    /** The chat that this one was cleared from. */
    continues: string | null
    /** The chat that started this one as its peer, to hear another opinion. */
    askedBy: string | null
    /** The chat that handed this one a part of its own work. What it cost is a cost of that chat. */
    delegatedBy: string | null
    /** The chat whose request this one went on with, after a person started it fresh. If it was
     *  deleted, the newest one before it that is left, if any. */
    startedFreshFrom: string | null
  }
  /** Which benchmark task this was an attempt at. A chat never says which task it belongs to. */
  task: { set: string; arm: string; id: string; repetition: number } | null
  /** Contract and policy versions behind what is said here. */
  rules: Record<string, string>
  configurations: WorkConfiguration[]
  /** In the order they took over, so the last one has the work now. None when a chat's program never
   *  got as far as a conversation, and what that cost isn't known. */
  attempts: WorkAttempt[]
  claims: {
    count: Known<number>
    first: Known<WorkClaim | null>
    newest: Known<WorkClaim | null>
  }
  /** The corrections that Quirky allowed, which no person asked for. */
  corrections: Known<{ id: string; state: string }[]>
  /** What a person did in the whole run, as its runner counted it. For a chat it is in its traces. */
  interventions: Known<number>
  elapsedMs: Known<number>
  /** Only what the chat itself opened. */
  pullRequests: Known<WorkPullRequest[]>
}

export type WorkEvidenceHead = { id: string; revision: string }

/** What this host knows about the work of a project's chats. It says nothing about delivery. */
export type WorkEvidenceContext = {
  /**
   * Every chat of the project, in pages. One that no complete pass names was deleted. `holding` names
   * each trace collection that the plugin still has anything of; delete what `drop` lists before the
   * next call. An erase on the host counts as done only once `holding` no longer names it.
   */
  list(input: { projectKey: string; holding: string[]; cursor?: string }): Promise<
    | {
        state: 'ok'
        records: WorkEvidenceHead[]
        /** Chats kept out as holdouts. */
        withheld: number
        drop: string[]
        cursor: string | null
      }
    | { state: 'unavailable' }
  >
  /** At most 10 IDs. Those in `rest` didn't fit and have to be asked for again. */
  read(input: { projectKey: string; ids: string[] }): Promise<
    | {
        state: 'ok'
        records: { revision: string; record: WorkEvidenceRecord }[]
        gone: string[]
        rest: string[]
      }
    | { state: 'unavailable' }
  >
}
