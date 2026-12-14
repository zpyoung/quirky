export const MAX_TIMER_DELAY_MS = 2_147_483_647

export function isSafeTimerDelayMs(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_TIMER_DELAY_MS
  )
}

export function parsePositiveSafeIntegerText(raw: string): number | null {
  const trimmed = raw.trim()
  const value = parsePositiveSafeIntegerNumericText(trimmed)
  if (value === null) {
    return null
  }

  // the only non-decimal forms accepted by Number here are integer radix literals.
  const decimal = /^\+?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(trimmed)
  if (!decimal) {
    return value
  }

  // Number can round a nonzero fractional tail away, even for a safe integer.
  const [, whole, fraction = '', exponent = '0'] = decimal
  const point = whole.length + Number(exponent)
  const digits = whole + fraction
  for (let i = Math.max(0, point); i < digits.length; i++) {
    if (digits[i] !== '0') {
      return null
    }
  }
  return value
}

// Why: mirrors the CLI's own `Number()` coercion for generic `--timeout-ms`
// flags (cli/flags.ts getOptionalPositiveIntegerFlag). Text that coerces to an
// exact integer — `1000.0`, `600000.000000000000001` — is the budget the CLI
// will actually wait on, so rejecting it here would leave the caller's timer
// shorter than the CLI's and cut the request short. Callers that need exact
// text (orchestration ask) use parsePositiveSafeIntegerText instead.
export function parsePositiveSafeIntegerNumericText(raw: string): number | null {
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}
