import type { AgentTarget, AvatarAgentPresence } from '../../shared/avatar/avatar-agent-contract'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { AvatarFocusStore } from './avatar-focus-store'
import { personSentTurn, type AvatarJournalPage } from './avatar-turn-reading'

/** An input this soon after an avatar write is the avatar's own echo, not a person typing. */
export const AVATAR_TERMINAL_WRITE_ATTRIBUTION_MS = 2000

const RETAINED_WRITES_PER_PTY = 8

type PtyInputState = {
  writes: number[]
  lastPersonInputAt: number | null
  lastSeenInputAt: number | null
}

/**
 * Tells a person's typing from the avatar's own writes on a terminal. `readLastInputAt` keeps one
 * slot per PTY that an avatar write overwrites, so the person's value is banked each time the
 * slot is sampled and just before every noted write.
 */
export class AvatarTerminalWriteLog {
  private readonly byPty = new Map<string, PtyInputState>()

  constructor(private readonly readLastInputAt: (ptyId: string) => number | null) {}

  /** Call just before the avatar writes to the PTY. */
  noteAvatarWrite(ptyId: string, at: number, inputAt = this.readLastInputAt(ptyId)): void {
    const state = this.sample(ptyId, inputAt)
    state.writes.push(at)
    if (state.writes.length > RETAINED_WRITES_PER_PTY) {
      state.writes.shift()
    }
  }

  /** When a person last typed into the PTY, given the slot `readLastInputAt` holds now. */
  personInputAt(ptyId: string, slot: number | null): number | null {
    return this.sample(ptyId, slot).lastPersonInputAt
  }

  private sample(ptyId: string, slot: number | null): PtyInputState {
    let state = this.byPty.get(ptyId)
    if (!state) {
      state = { writes: [], lastPersonInputAt: null, lastSeenInputAt: null }
      this.byPty.set(ptyId, state)
    }
    if (slot !== null && slot !== state.lastSeenInputAt) {
      state.lastSeenInputAt = slot
      const isAvatarInput = state.writes.some(
        (at) => slot >= at && slot <= at + AVATAR_TERMINAL_WRITE_ATTRIBUTION_MS
      )
      if (!isAvatarInput) {
        state.lastPersonInputAt = slot
      }
    }
    return state
  }
}

let readTerminalInputAt: (ptyId: string) => number | null = () => null

/** Gives the host's write log its reader; startup calls it once with the runtime's terminal facts. */
export function bindAvatarTerminalInputReader(read: (ptyId: string) => number | null): void {
  readTerminalInputAt = read
}

const hostWriteLog = new AvatarTerminalWriteLog((ptyId) => readTerminalInputAt(ptyId))

/** The host's one log: the gate notes the avatar's terminal writes in it and presence reads it. */
export function avatarTerminalWriteLog(): AvatarTerminalWriteLog {
  return hostWriteLog
}

export type AvatarAgentPresenceDeps = {
  /** The newest rows of the chat's own conversation; throws when the host can't read it. */
  readChatPage(sessionId: string): Promise<AvatarJournalPage>
  /** The PTY a terminal handle names, or null when there is none. */
  resolvePtyId(handle: string): string | null
  readLastInputAt(ptyId: string): number | null
  writeLog: AvatarTerminalWriteLog
  focus: Pick<AvatarFocusStore, 'isFocused'>
}

/** When a person last sent the chat a message or queued send, from the rows on `page`. */
export function lastPersonSendAt(page: AvatarJournalPage): number | null {
  let newest: number | null = null
  for (const submission of page.submissions) {
    const turn = { userItemId: agentJournalSubmissionKey(submission.clientMessageId) }
    if (
      personSentTurn(page, turn, submission.clientMessageId) &&
      (newest === null || submission.submittedAt > newest)
    ) {
      newest = submission.submittedAt
    }
  }
  return newest
}

/**
 * What the gate learns before an avatar message may interrupt an agent's user: when a person last
 * typed to it and whether a client reports them looking at it. A worker has no person input.
 */
export async function readAvatarAgentPresence(
  deps: AvatarAgentPresenceDeps,
  target: AgentTarget,
  now: number
): Promise<AvatarAgentPresence> {
  const focused = deps.focus.isFocused(target, now)
  switch (target.kind) {
    case 'chat':
      return {
        lastPersonInputAt: lastPersonSendAt(await deps.readChatPage(target.sessionId)),
        focused
      }
    case 'terminal': {
      const ptyId = deps.resolvePtyId(target.handle)
      return {
        lastPersonInputAt:
          ptyId === null ? null : deps.writeLog.personInputAt(ptyId, deps.readLastInputAt(ptyId)),
        focused
      }
    }
    case 'worker':
      return { lastPersonInputAt: null, focused }
  }
}
