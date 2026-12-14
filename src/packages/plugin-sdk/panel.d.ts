export declare function invoke(id: string, input?: unknown): Promise<unknown>

export declare function onPanelSlot(
  handler: (target: { slotId: string; projectKey?: string; groupId?: string }) => void
): () => void

export declare function onPanelCommand(
  handler: (
    command: string,
    selection?: { projectKey: string; editor?: { path: string; line?: number } }
  ) => void
): () => void

export declare function registerView(
  version: number,
  capture: () => unknown,
  restore: (value: unknown) => void | Promise<void>
): void
