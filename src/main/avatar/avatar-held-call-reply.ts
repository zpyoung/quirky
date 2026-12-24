import { AVATAR_HELD_CALL_METHOD } from '../../shared/avatar/avatar-envelopes'
import type { AvatarFloorOutcome, AvatarFloorReason } from './avatar-floor-hold'
import { AvatarGateError, type AvatarGateResult } from './avatar-gate-contract'
import { isCallFrameCurrent, type AvatarGateServices, type CallFrame } from './avatar-gate-services'
import type { AvatarStores } from './avatar-stores'

/** How long a call waits on its card before the avatar gets its turn back. */
export const AVATAR_HELD_CALL_REPLY_MS = 15_000

export { AVATAR_HELD_CALL_METHOD }

/** What the avatar's tool call returns once its card has waited past the reply window. */
export const AVATAR_HELD_CALL_RESULT = {
  waitingForUser: true,
  message:
    "This waits for the user's answer on its card. Don't call it again or wait for it: carry on with other work and answer new messages. If they say yes it runs then, and its outcome reaches you as a userAction with method avatar.heldCall."
} as const

/**
 * One avatar call's link to its card. While the call is answered inside the reply window it
 * behaves as before: its signal follows the tool call's, and the turn waits. Once a card has
 * waited past the window the call is released to finish on the user's answer: its signal no
 * longer follows the tool call or the turn, and `released` resolves so the turn can go on.
 */
export class AvatarHeldCallReply {
  private readonly controller = new AbortController()
  private readonly releaseListeners = new Set<() => void>()
  private resolveReleased: () => void = () => {}
  private timer: ReturnType<typeof setTimeout> | null = null
  private openCards = 0
  private done = false
  private unfollow: () => void = () => {}
  readonly released: Promise<void>
  isReleased = false

  constructor(
    callSignal: AbortSignal | undefined,
    private readonly replyMs: number = AVATAR_HELD_CALL_REPLY_MS
  ) {
    this.released = new Promise((resolve) => {
      this.resolveReleased = resolve
    })
    if (callSignal?.aborted) {
      this.controller.abort()
    } else if (callSignal !== undefined) {
      const abort = (): void => this.controller.abort()
      callSignal.addEventListener('abort', abort, { once: true })
      this.unfollow = () => callSignal.removeEventListener('abort', abort)
    }
  }

  /** Follows the tool call until release; after that only the card's own answer ends the call. */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /** Counts `answer` as an open card until it settles, starting the reply window on the first. */
  async whileCardOpen<T>(answer: Promise<T>): Promise<T> {
    this.openCards += 1
    if (this.timer === null && !this.isReleased && !this.done) {
      this.timer = setTimeout(() => this.release(), this.replyMs)
      this.timer.unref?.()
    }
    try {
      return await answer
    } finally {
      this.openCards = Math.max(0, this.openCards - 1)
      if (this.openCards === 0) {
        this.clearTimer()
      }
    }
  }

  /** Runs `listener` once the call outlives its turn, so turn-bound cancels can let go of it. */
  onRelease(listener: () => void): () => void {
    if (this.isReleased) {
      listener()
      return () => {}
    }
    this.releaseListeners.add(listener)
    return () => this.releaseListeners.delete(listener)
  }

  /** The call settled; nothing is released after this. */
  finish(): void {
    this.done = true
    this.clearTimer()
    this.unfollow()
  }

  private release(): void {
    this.timer = null
    if (this.done || this.openCards === 0) {
      return
    }
    this.isReleased = true
    this.unfollow()
    for (const listener of this.releaseListeners) {
      listener()
    }
    this.releaseListeners.clear()
    this.resolveReleased()
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

const RELEASED_CALL_GONE =
  'The avatar session that asked has ended, so your yes ran nothing. Ask the avatar again if you still want it.'

/** Refuses a yes to a released call whose avatar session was switched off or replaced meanwhile. */
export function assertReleasedCallCurrent(
  svc: AvatarGateServices,
  frame: CallFrame,
  outcome: AvatarFloorOutcome,
  reasons: AvatarFloorReason[]
): void {
  if (
    outcome === 'approved' &&
    frame.heldReply?.isReleased === true &&
    !isCallFrameCurrent(svc, frame)
  ) {
    throw svc.refuse(frame, 'avatar_floor_cancelled', RELEASED_CALL_GONE, { reasons })
  }
}

/** Told to the avatar when a call failed after the yes: the host may have done the work anyway. */
const FAILED_AFTER_YES =
  'It failed after the yes and may have run anyway. Check its current state before retrying.'

/** Told to the avatar when a released card got no answer, so it doesn't put the card up again unasked. */
const UNANSWERED_CARD =
  "Don't ask again until the user writes: they may be away, and a new card would only wait the same way."

function heldErrorOutcome(error: unknown, message: string): Record<string, unknown> {
  if (!(error instanceof AvatarGateError)) {
    return { outcome: 'failed', message: `${FAILED_AFTER_YES} ${message}` }
  }
  return error.code === 'avatar_floor_timed_out'
    ? { outcome: 'unanswered', code: error.code, message: `${message} ${UNANSWERED_CARD}` }
    : { outcome: 'not-run', code: error.code, message }
}

// the outcome entry must stay under the log's body cap, or it loses the method that routes it
const HELD_OUTCOME_PREVIEW_CHARS = 4000

function logHeldOutcome(
  log: AvatarStores['log'],
  frame: CallFrame,
  outcome: Record<string, unknown>
): void {
  frame.heldReply?.finish()
  try {
    log.append({
      kind: 'held',
      target: frame.target,
      body: {
        method: AVATAR_HELD_CALL_METHOD,
        verb: frame.verb.name,
        host: frame.hostId,
        ...(frame.approvedHoldAskId === undefined
          ? {}
          : { approvedAskId: frame.approvedHoldAskId }),
        ...outcome
      }
    })
  } catch (error) {
    console.warn('[avatar] a held call outcome could not reach the avatar', {
      verb: frame.verb.name,
      error: String(error)
    })
  }
}

/**
 * Runs an avatar call that may hold on a card. Answered within `replyMs`, it returns as before.
 * Past that it returns `AVATAR_HELD_CALL_RESULT` and finishes on the card's answer, logging how it
 * ended as `avatar.heldCall` for the avatar.
 */
export async function invokeUntilHeld(
  frame: CallFrame,
  replyMs: number,
  log: AvatarStores['log'],
  run: (frame: CallFrame) => Promise<AvatarGateResult>
): Promise<AvatarGateResult> {
  const reply = new AvatarHeldCallReply(frame.signal, replyMs)
  frame.heldReply = reply
  frame.signal = reply.signal
  const work = run(frame)
  try {
    const answered = await Promise.race([
      work.then((result) => ({ result })),
      reply.released.then(() => null)
    ])
    if (answered !== null) {
      reply.finish()
      return answered.result
    }
  } catch (error) {
    reply.finish()
    throw error
  }
  void work.then(
    (result) =>
      logHeldOutcome(log, frame, {
        outcome: 'ran',
        result: (JSON.stringify(result.result) ?? 'null').slice(0, HELD_OUTCOME_PREVIEW_CHARS)
      }),
    (error: unknown) => {
      const message = (error instanceof Error ? error.message : String(error)).slice(
        0,
        HELD_OUTCOME_PREVIEW_CHARS
      )
      logHeldOutcome(log, frame, heldErrorOutcome(error, message))
    }
  )
  return { result: AVATAR_HELD_CALL_RESULT }
}
