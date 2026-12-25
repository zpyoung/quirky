// When a paid run may start: only with a ceiling, a model, a sign-in and a file, all of them named.

const DEFAULT_ATTEMPT_USD = 0.25
const PLAIN_ARGUMENT = /^[A-Za-z0-9][A-Za-z0-9:._/@-]*$/

const positive = (text) => (Number(text) > 0 && Number.isFinite(Number(text)) ? Number(text) : null)

/** `{ options }` for a paid run, `{ problem }` for half of one, and neither for a scripted run. */
export function readLiveOptions(values) {
  const { live, model, effort = 'medium', out } = values
  const signIn = values['sign-in']
  if (!live) {
    const stray = ['max-cost-usd', 'attempt-usd', 'model', 'effort', 'sign-in', 'out'].find(
      (name) => values[name] !== undefined
    )
    return stray ? { problem: `--${stray} is only for a paid run, which needs --live` } : {}
  }
  const maxCostUsd = positive(values['max-cost-usd'])
  const attemptUsd = positive(values['attempt-usd'] ?? DEFAULT_ATTEMPT_USD)
  const repetitions = positive(values.repetitions ?? 3)
  if (!maxCostUsd) {
    return { problem: 'A paid run needs --max-cost-usd, the most it may cost' }
  }
  if (!attemptUsd || attemptUsd > maxCostUsd || !Number.isInteger(repetitions)) {
    return { problem: '--max-cost-usd has to cover at least one attempt' }
  }
  if (!model || !signIn || !out || ![model, effort].every((each) => PLAIN_ARGUMENT.test(each))) {
    return { problem: 'A paid run needs --model, --sign-in and --out' }
  }
  return {
    options: { maxCostUsd, attemptUsd, repetitions, model, effort, signIn, out }
  }
}
