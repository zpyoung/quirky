// What the delegation module of a Pi chat and Quirky say to each other.

/** One bounded task for a specialist. Quirky holds it to all of this, whatever the question says. */
export type DelegatedTaskRequest = {
  /** Only an `edit` changes files, in a copy of the workspace. A `review` is never done by a session
   *  that wrote what it reviews. */
  kind: 'investigate' | 'review' | 'edit'
  title: string
  question: string
  deliverable: string
  /** Files and folders of the workspace it may use; none means the whole workspace. */
  paths?: string[]
  tools?: ('read' | 'grep' | 'find' | 'ls' | 'edit' | 'write')[]
  /** Another model than the agent's own. */
  model?: string
  /** The work's own kind for model routing. Without it, the kind above implies the role. */
  role?:
    | 'planning'
    | 'implementation'
    | 'exploration'
    | 'tests'
    | 'independent_review'
    | 'difficult_debugging'
    | 'summarization'
  /** How much a wrong or incapable model would cost here. */
  risk?: 'low' | 'medium' | 'high'
  /** The task must not run on a remote endpoint. */
  localOnly?: boolean
  minutes?: number
  budgetUsd?: number
  /** For a review: the finished edit task it assesses. */
  reviews?: string
}

/** `text` is written for the agent. `running` can be asked for again. */
type DelegationAnswer = {
  status: 'running' | 'settled' | 'refused'
  id: string | null
  text: string
}

/** `callId` is the tool call's: the same start sent twice starts once, and results handed to a call
 *  count as delivered when Pi says that it ended well. */
export type DelegationMessages = {
  requests: {
    start: {
      params: {
        callId: string
        background: boolean
        tasks: DelegatedTaskRequest[]
        /** The tools the agent may use now; no task gets more. */
        leadTools: string[]
      }
      result: DelegationAnswer
    }
    /** Waits up to `waitMs`, at most 20 seconds. Without an `id`, the oldest results not read yet. */
    results: {
      params: { callId: string; id: string | null; waitMs: number }
      result: DelegationAnswer
    }
    stop: {
      params: { callId: string; id: string | null; taskId: string | null }
      result: DelegationAnswer
    }
  }
  events: Record<never, never>
  commands: Record<never, never>
}
