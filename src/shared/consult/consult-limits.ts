/** How long one peer turn, consult or debate, may run before it is cancelled as `timed-out`.
 *  Independent of the CLI's chunked wait, which only bounds one `consult.wait` call. */
export const CONSULT_PEER_TURN_TIMEOUT_MS = 15 * 60_000

export const CONSULT_BUDGET_PER_MESSAGE_DEFAULT = 3
export const CONSULT_BUDGET_PER_MESSAGE_MIN = 1
export const CONSULT_BUDGET_PER_MESSAGE_MAX = 20

export const DEBATE_DEFAULT_ROUNDS_DEFAULT = 3
export const DEBATE_ROUNDS_MIN = 1
export const DEBATE_ROUNDS_MAX = 10

function clampedInteger(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
    return fallback
  }
  return Math.min(max, Math.max(min, raw))
}

/** Consults the lead may start per owner message. A non-integer reads as the default, never as
 *  unlimited; an integer out of range is clamped. */
export function resolveConsultBudgetPerMessage(raw: unknown): number {
  return clampedInteger(
    raw,
    CONSULT_BUDGET_PER_MESSAGE_DEFAULT,
    CONSULT_BUDGET_PER_MESSAGE_MIN,
    CONSULT_BUDGET_PER_MESSAGE_MAX
  )
}

/** Rounds a debate runs when `/debate` names none. Same coercion as the consult budget. */
export function resolveDebateDefaultRounds(raw: unknown): number {
  return clampedInteger(raw, DEBATE_DEFAULT_ROUNDS_DEFAULT, DEBATE_ROUNDS_MIN, DEBATE_ROUNDS_MAX)
}
