// What the Claude and ACP permission gates ask before a tool call: whether this chat's workflow
// is read-only, and where it may still write. The host installs the one source for its process.

export type WorkflowReadOnlyGate = {
  scratchDir: string
  sessionFolder: string
}

/** Answers at once when the host already knows the chat's workflow, else once it has read it. */
type WorkflowGateSource = (
  sessionId: string
) => WorkflowReadOnlyGate | null | Promise<WorkflowReadOnlyGate | null>

let installedSource: WorkflowGateSource | null = null

/** Installs the host's answer, or removes it with null. */
export function installWorkflowReadOnlyGateSource(source: WorkflowGateSource | null): void {
  installedSource = source
}

/** The gate for a chat whose workflow is read-only; null when there is none to enforce. */
export async function workflowReadOnlyGate(
  sessionId: string
): Promise<WorkflowReadOnlyGate | null> {
  return workflowReadOnlyGateNow(sessionId)
}

/**
 * `workflowReadOnlyGate` without the wait: a chat the host knows has no read-only workflow
 * answers null in the same tick, so its permission request is not held up behind a promise.
 */
export function workflowReadOnlyGateNow(
  sessionId: string
): WorkflowReadOnlyGate | null | Promise<WorkflowReadOnlyGate | null> {
  return installedSource ? installedSource(sessionId) : null
}

/** Whether this process enforces workflow gates at all: a gate with no source stays synchronous. */
export function workflowReadOnlyGateInstalled(): boolean {
  return installedSource !== null
}
