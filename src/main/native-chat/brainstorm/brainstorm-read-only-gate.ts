// What the Claude and ACP permission gates ask before a tool call: whether this chat's brainstorm
// is read-only, and where it may still write. The host installs the one source for its process.

export type BrainstormReadOnlyGate = {
  scratchDir: string
  sessionFolder: string
}

/** Answers at once when the host already knows the chat's brainstorm, else once it has read it. */
type BrainstormGateSource = (
  sessionId: string
) => BrainstormReadOnlyGate | null | Promise<BrainstormReadOnlyGate | null>

let installedSource: BrainstormGateSource | null = null

/** Installs the host's answer, or removes it with null. */
export function installBrainstormReadOnlyGateSource(source: BrainstormGateSource | null): void {
  installedSource = source
}

/** The gate for a chat whose brainstorm is read-only; null when there is none to enforce. */
export async function brainstormReadOnlyGate(
  sessionId: string
): Promise<BrainstormReadOnlyGate | null> {
  return brainstormReadOnlyGateNow(sessionId)
}

/**
 * `brainstormReadOnlyGate` without the wait: a chat the host knows has no read-only brainstorm
 * answers null in the same tick, so its permission request is not held up behind a promise.
 */
export function brainstormReadOnlyGateNow(
  sessionId: string
): BrainstormReadOnlyGate | null | Promise<BrainstormReadOnlyGate | null> {
  return installedSource ? installedSource(sessionId) : null
}

/** Whether this process enforces brainstorm gates at all: a gate with no source stays synchronous. */
export function brainstormReadOnlyGateInstalled(): boolean {
  return installedSource !== null
}
