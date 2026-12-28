import type { ChatBlock, ChatValues, ChatView } from './chat.js'

export type WorkflowPanelState = {
  surface: 'transcript' | 'sidePanel'
  blocks: ChatBlock[]
  progress?: ChatView['progress']
  values: ChatValues
  busy: boolean
}

export type WorkflowPanelControls = {
  update(id: string, value: string | string[]): Promise<void>
  act(id: string): Promise<void>
  resize(height: number): Promise<void>
}

/** Controls are bound to this render. The host owns persistence and confirmations. */
export declare function onWorkflowPanel(
  handler: (state: WorkflowPanelState, controls: WorkflowPanelControls) => void
): () => void

export declare function invoke(id: string, input?: unknown): Promise<unknown>

export declare function onPanelSlot(
  handler: (target: {
    /** A slot from your manifest, or `quirky:approval` for one of your owner approvals. */
    slotId: string
    projectKey?: string
    groupId?: string
    /** The workspace the slot was opened on. Older hosts never send it. */
    workspaceKey?: `folder:${string}` | `worktree:${string}`
    /** An id your plugin chose, such as a sidebar item's or an approval's `correlationId`. Never a workspace. */
    resourceId?: string
  }) => void
): () => void

export type EditorSelection = {
  path: string
  line?: number
  /** This and the fields below are only sent to an `editorRange` command. */
  workspaceId?: string
  lines?: { start: number; end: number }
  /** The buffer differs from the file on disk. */
  unsaved?: boolean
}

export declare function onPanelCommand(
  handler: (
    command: string,
    selection?: { projectKey: string; editor?: EditorSelection },
    presentation?: 'dialog'
  ) => void
): () => void

/** Runs in the panel named by `contributes.captureReview`, with the ID that `ctx.captures` takes. */
export declare function onCaptureReview(handler: (captureId: string) => void): () => void

/** Where a record of yours can be saved, or null when nothing can save one. Then show no button. */
export declare function captureDestination(): Promise<{ title: string } | null>

/**
 * Opens that review for one of your records. Call it from the user's own click. It answers false
 * when the review could not be opened. Your plugin must provide `captures.resolve` version 1.
 */
export declare function offerCapture(offer: {
  projectKey: string
  title: string
  record: { type: string; id: string; revision?: string }
}): Promise<boolean>

/**
 * Opens one of your granted project's open sessions in this app, on the user's own click. It answers
 * false when the session is gone, the project is not granted to your plugin, or the host is too old.
 */
export declare function openAgentSession(target: {
  projectKey: string
  sessionId: string
}): Promise<boolean>

/** Runs when the panel's tab is shown again after being hidden. Older hosts never call it. */
export declare function onPanelShown(handler: () => void): () => void

/** Runs when the panel's tab is hidden. It never runs when a tab closes or on an older host. */
export declare function onPanelHidden(handler: () => void): () => void

/** Runs when the panel gets a new session. Calls that were waiting for an answer may never get one. */
export declare function onPanelResync(handler: () => void): () => void

/** Closes the dialog showing this panel. Does nothing when the panel is a tab. */
export declare function closePanel(): void

export declare function registerView(
  version: number,
  capture: () => unknown,
  restore: (value: unknown) => void | Promise<void>
): void

/**
 * Text for the reader's language, from one catalog per language. Catalogs are keyed by message ID or
 * by the English text itself, which needs no `en` catalog. A missing message falls back to English,
 * then to its key.
 */
export declare function panelMessages(
  catalogs: Record<string, Record<string, string>>,
  tag: string
): {
  /** The catalog in use, or `en`. Set it as the document's `lang`. */
  language: string
  /** Fills each `{name}` slot from `values`. */
  t: (key: string, values?: Record<string, string | number>) => string
}
