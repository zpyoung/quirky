import { sanitizeAgentPromptText } from '../../../../shared/agent-prompt-injection'
import { withTimeout } from '../../../../shared/promise-timeout-fallback'
import { waitForAgentPromptDelay } from '../../quirky-runtime-core'

const RETRY_PERIOD_MS = 1000
const RETRY_BUDGET_MS = 30_000
const FOLDED_DRAFT = /^\u25b8 (\d+) (?:lines|\u884c)\u30fb(\d+) (?:chars|\u5b57)\u30fb[^\n]*$/u

type Observation = { outputSequence: number; draft: string }

export async function submitHeldDshDraft(options: {
  prompt: string
  firstSubmitSequence: number
  read: () => Observation | null
  beforeRetry: () => Promise<void>
  submit: () => boolean
  signal: AbortSignal
}): Promise<number> {
  const expected = sanitizeAgentPromptText(options.prompt)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '        ')
  const expectedText = expected.trim()
  let expectedLines: number | undefined
  const matches = (draft: string) => {
    if (draft === expectedText) {
      return true
    }
    const match = FOLDED_DRAFT.exec(draft)
    if (!match || Number(match[2]) !== expected.length) {
      return false
    }
    expectedLines ??= expected.split('\n').length
    return Number(match[1]) === expectedLines
  }
  const deadline = Date.now() + RETRY_BUDGET_MS
  let lastSubmitSequence = options.firstSubmitSequence
  let submitted = 0
  const heldAfterLastSubmit = (): Observation | null => {
    const current = options.read()
    return current && current.outputSequence > lastSubmitSequence && matches(current.draft)
      ? current
      : null
  }
  try {
    while (Date.now() + RETRY_PERIOD_MS <= deadline) {
      await waitForAgentPromptDelay(RETRY_PERIOD_MS, options.signal)
      if (!heldAfterLastSubmit()) {
        break
      }
      const remaining = deadline - Date.now()
      if (
        remaining <= 0 ||
        !(await withTimeout(
          options.beforeRetry().then(() => true),
          remaining,
          false
        ))
      ) {
        break
      }
      const current = heldAfterLastSubmit()
      if (!current || options.signal.aborted || Date.now() > deadline || !options.submit()) {
        break
      }
      lastSubmitSequence = current.outputSequence
      submitted += 1
    }
  } catch {
    // The first Enter already reached the PTY. Do not invalidate it when a later check fails.
  }
  return submitted
}
