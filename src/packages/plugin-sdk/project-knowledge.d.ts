// What the project-knowledge module of a Pi chat and Quirky say to each other.

export type KnowledgeKind =
  | 'decision'
  | 'invariant'
  | 'failure-mode'
  | 'guidance'
  | 'pattern'
  | 'preference'
/** Something worth remembering for the project's later chats. Quirky keeps it back until a person
 *  approves it, or the named check fails before the change and passes after it. */
export type KnowledgeProposal = {
  kind: KnowledgeKind
  text: string
  scope: { paths: string[]; symbols: string[] }
  confidence: 'low' | 'medium' | 'high'
  /** When to stop trusting it. Each path is one file that is there, not a folder or a glob. */
  conditions?: (
    | { kind: 'symbol-gone'; path: string; symbol: string }
    | { kind: 'file-changed'; path: string }
  )[]
  /** What it was taken from. */
  resource?: {
    locator: string
    revision: string
    digest?: string | null
    provenance: { label: string; url?: string }
  }
  supersedes?: string
  checkId?: string
}
/** Why no check can put an entry in force without the person. */
export type KnowledgeCheckBar = 'kind' | 'no-paths' | 'from-source' | 'replaces-approved'
export type KnowledgeRefusal =
  | 'changed'
  | 'cannot-watch'
  | 'looks-like-credential'
  | 'looks-like-reasoning'
  | 'too-long'
  | 'full'
  | 'known'
  | 'rejected-before'
  | 'unknown-entry'
  | 'no-project'
  | 'unavailable'

/** Quirky decides what is kept, believed and sent; the last goes out with the pinned context. */
export type ProjectKnowledgeMessages = {
  requests: {
    /** `callId` is the tool call's: the same proposal sent twice is made once. */
    propose: {
      params: { callId: string; proposal: KnowledgeProposal }
      /** `checkBar` says why the check named in `checkId` can't stand in for the person. */
      result:
        | { status: 'waiting'; id: string; checkBar?: KnowledgeCheckBar }
        | { status: 'refused'; reason: KnowledgeRefusal }
    }
    /** `where` is an instruction file, or `pinned`. Quirky looks for the quoted words itself. */
    'report-conflict': {
      params: { id: string; where: string; quote: string }
      result: { status: 'held' | 'not-found' | 'unknown-entry' | 'unavailable' }
    }
    review: { params: Record<string, never>; result: { waiting: number; verified: number } }
  }
  /** What the chat is working on: words of the last message, and what it has changed. */
  events: { focus: { words: string[]; files: string[]; symbols: string[] } }
  /** A person decided about an entry, here or in another chat of the project. */
  commands: { 'show-waiting': { params: { waiting: number }; result: { shown: boolean } } }
}
