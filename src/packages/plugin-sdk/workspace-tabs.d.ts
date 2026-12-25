import type { FileReference } from './file-references.js'

type TabOfFile = { kind: 'file'; reference: FileReference }
/** An http or https address without a user name, a password or a sign-in token. */
type TabOfPage = { kind: 'page'; url: string }

type OneWorkspace = {
  projectKey: string
  /** `worktree:…` or `folder:…`, as the project catalog names it. */
  workspaceId: string
}

export type WorkspaceTabUnavailable = {
  status: 'unavailable'
  reason:
    | 'remote'
    | 'offline'
    | 'missing'
    | 'ambiguous'
    | 'replaced'
    | 'outside'
    | 'no_window'
    | 'no_answer'
    | 'never_opened'
    | 'not_owned'
}

export type WorkspaceTabState = {
  /**
   * `closed` is only for a terminal that was closed, or that the host can't tell from one.
   * `unknown`: the same operation still runs, or no window answered.
   */
  state: 'open' | 'closed' | 'absent' | 'unknown'
  /** The tab your operation made is there, but shows something else now. */
  elsewhere?: true
  /** It isn't open, and this host has no window to open it in. */
  reason?: 'no_window'
}

/**
 * Tabs in a workspace of an approved project. Nothing here closes a tab, runs a command, brings
 * Quirky to the front or changes which tab or workspace is shown.
 */
export type WorkspaceTabsContext = {
  /** Up to 20 items, answered in the same order. Any caller may ask. */
  find(
    input: OneWorkspace & {
      items: {
        item: TabOfFile | TabOfPage | { kind: 'terminal' }
        /** Also looks for the tab of this operation. A terminal is only found by it. */
        operationId?: string
      }[]
    }
  ): Promise<{ neverOpened: boolean; items: WorkspaceTabState[] }>
  /** Only for the desktop app. Opens nothing when the workspace already shows the item. */
  open(
    input: OneWorkspace & {
      /** Your own name for this tab, 8 to 100 characters. Ask again with the same one. */
      operationId: string
      item: TabOfFile | TabOfPage
    }
  ): Promise<{ status: 'reused' | 'opened'; elsewhere?: true } | WorkspaceTabUnavailable>
  /** Only for the desktop app. Starts an empty shell in the workspace. */
  startTerminal(
    input: OneWorkspace & { operationId: string; title: string }
  ): Promise<{ status: 'started' | 'exists' | 'closed' } | WorkspaceTabUnavailable>
}
