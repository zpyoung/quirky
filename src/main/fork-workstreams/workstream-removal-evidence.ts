import type { MemberEvidence } from './workstream-close'

const CAPTURE_TTL_MS = 10 * 60 * 1000

type Capture = { hostId: string; workspaceKey: string; evidence: MemberEvidence | null; at: number }

/**
 * What a member's worktree held just before something else removed it. The removal observer only
 * hears of the removal afterwards, when git can no longer say what was discarded; a removal that
 * fails leaves its capture behind, so entries expire.
 */
export class RemovalEvidenceCaptures {
  private captures: Capture[] = []

  constructor(private readonly now: () => number) {}

  /** Notes that a member's removal has begun; the evidence is filled in once it is read. */
  begin(hostId: string, workspaceKey: string): Capture {
    const capture: Capture = { hostId, workspaceKey, evidence: null, at: this.now() }
    const cutoff = this.now() - CAPTURE_TTL_MS
    this.captures = [...this.captures.filter((entry) => entry.at >= cutoff), capture]
    return capture
  }

  /** The capture for a worktree on this host, or on whichever host captured it when none is named. */
  find(workspaceKey: string, hostId: string | undefined): Capture | undefined {
    return this.captures.findLast(
      (entry) =>
        entry.workspaceKey === workspaceKey && (hostId === undefined || entry.hostId === hostId)
    )
  }

  discard(capture: Capture): void {
    this.captures = this.captures.filter((entry) => entry !== capture)
  }
}
