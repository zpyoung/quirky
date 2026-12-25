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

/** Runs when the panel's tab is shown again after being hidden. Older hosts never call it. */
export declare function onPanelShown(handler: () => void): () => void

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
