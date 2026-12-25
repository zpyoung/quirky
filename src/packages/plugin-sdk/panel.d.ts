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
    slotId: string
    projectKey?: string
    groupId?: string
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

/** Runs when the panel's tab is hidden. It never runs when a tab closes or on an older host. */
export declare function onPanelHidden(handler: () => void): () => void

/** Closes the dialog showing this panel. Does nothing when the panel is a tab. */
export declare function closePanel(): void

export declare function registerView(
  version: number,
  capture: () => unknown,
  restore: (value: unknown) => void | Promise<void>
): void
