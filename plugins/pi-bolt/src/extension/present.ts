import {
  defineHarnessModule,
  HarnessBridgeError,
  type DecisionDescriptor,
  type HarnessModuleBridge,
  type HarnessToolCall,
  type HarnessToolResult,
  type ViewReceipt
} from '@quirky/plugin-sdk/harness-bridge'
import { PRESENT_PARAMETERS, REPORT_BYTES } from './present-parameters'

const REQUEST_TIMEOUT_MS = 4000
/** Before each new try, long enough for a dropped connection to come back. */
const RETRY_AFTER_MS = [500, 2000]
/** Answers that say for certain that nothing was shown. */
const NOTHING_SHOWN = ['module-off', 'unknown-message', 'invalid', 'too-large']

const IN_TEXT =
  'Give the user the answer in ordinary text instead, and don’t call present again now.'

const KEPT_CURRENT: Partial<Record<ViewReceipt['template'], string>> = {
  'progress.v1': ' Quirky keeps it current from here, so don’t call present to update it.',
  'benchmark.v1':
    ' Quirky keeps the checks it names current. For new measurements, call present with the same title; it updates this report.'
}

type Bridge = HarnessModuleBridge<'present'>
type Call = { callId: string; report: unknown }
/** What a call keeps for the next one. Only `unconfirmed` leaves something to find out. */
type Details =
  | { status: 'shown'; receipt: ViewReceipt; decision?: DecisionDescriptor }
  | { status: 'refused' | 'unavailable' }
  | ({ status: 'unconfirmed' } & Call)

const answer = (text: string, details: Details, isError = false): HarnessToolResult => ({
  text,
  details,
  isError
})

const unavailable = (): HarnessToolResult =>
  answer(`Quirky can’t show reports in this chat right now. ${IN_TEXT}`, { status: 'unavailable' })

const unconfirmed = (call: Call): HarnessToolResult =>
  answer(`Quirky didn’t confirm the report, so the user may or may not see it. ${IN_TEXT}`, {
    status: 'unconfirmed',
    ...call
  })

const shown = (
  receipt: ViewReceipt,
  said: string,
  decision?: DecisionDescriptor
): HarnessToolResult =>
  answer(`${said} Receipt: ${JSON.stringify(receipt)}`, { status: 'shown', receipt, decision })

function pause(delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, delayMs)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Asks until Quirky answers. The same call always names the same view, so asking twice is safe. */
async function settled<T>(
  signal: AbortSignal | undefined,
  ask: () => Promise<T>
): Promise<T | 'nothing-shown' | 'unconfirmed'> {
  for (const delayMs of [...RETRY_AFTER_MS, null]) {
    try {
      return await ask()
    } catch (error) {
      if (!(error instanceof HarnessBridgeError)) {
        throw error
      }
      if (NOTHING_SHOWN.includes(error.code)) {
        return 'nothing-shown'
      }
    }
    if (delayMs === null || signal?.aborted) {
      break
    }
    await pause(delayMs, signal)
  }
  return 'unconfirmed'
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** The last report nobody confirmed: cut off while it was being sent, or never answered. */
function unsettledCall({ earlierCalls }: HarnessToolCall): Call | null {
  const last = earlierCalls().at(-1)
  if (!last) {
    return null
  }
  const { toolCallId, params, details } = last
  const status = isRecord(details) ? details.status : undefined
  if (isRecord(details) && status === 'unconfirmed') {
    return typeof details.callId === 'string'
      ? { callId: details.callId, report: details.report }
      : null
  }
  return status === undefined ? { callId: toolCallId, report: params } : null
}

/** The receipt of `call` if it was shown after all, null if it wasn't. */
async function findEarlier(bridge: Bridge, call: Call, signal: AbortSignal | undefined) {
  const found = await settled(signal, () =>
    bridge.request('receipt', call, { timeoutMs: REQUEST_TIMEOUT_MS, signal })
  )
  return found === 'unconfirmed' ? found : found === 'nothing-shown' ? null : found.receipt
}

async function publish(
  bridge: Bridge,
  report: unknown,
  toolCall: HarnessToolCall
): Promise<HarnessToolResult> {
  const { toolCallId, signal } = toolCall
  const earlier = unsettledCall(toolCall)
  if (earlier) {
    const receipt = await findEarlier(bridge, earlier, signal)
    if (receipt === 'unconfirmed') {
      return unconfirmed(earlier)
    }
    if (receipt) {
      return shown(
        receipt,
        'Your earlier report did reach the user, so this one was not opened. Don’t repeat it. If this one says something different, call present again.'
      )
    }
  }
  const call = { callId: toolCallId, report }
  const outcome = await settled(signal, () =>
    bridge.request('publish', call, { timeoutMs: REQUEST_TIMEOUT_MS, signal })
  )
  if (outcome === 'unconfirmed') {
    return unconfirmed(call)
  }
  if (outcome === 'nothing-shown' || outcome.status === 'unavailable') {
    return unavailable()
  }
  if (outcome.status === 'refused') {
    // Pi only passes on the templates of this tool, so a Quirky that knows fewer is an older one.
    if (outcome.errors.some(({ path }) => path === 'template')) {
      return answer(
        'The report was not shown: this chat’s Quirky is older and lacks that template. Use report.v1 or ordinary text.',
        { status: 'refused' },
        true
      )
    }
    const problems = outcome.errors.map(({ path, message }) => `- ${path}: ${message}`).join('\n')
    return answer(
      `The report was not shown. Fix these fields and call present again:\n${problems}`,
      { status: 'refused' },
      true
    )
  }
  const { receipt, decision } = outcome
  return shown(
    receipt,
    `The user now sees the summary and the report. Don’t repeat either.${KEPT_CURRENT[receipt.template] ?? ''}`,
    decision
  )
}

/** Pi repeats a call it refuses in full, so one that is far too long is stopped before that. */
function withinLimit(report: unknown): unknown {
  const bytes = new TextEncoder().encode(JSON.stringify(report)).byteLength
  if (bytes > REPORT_BYTES) {
    throw new Error(
      `The report was not shown.\n- report: is ${bytes} bytes; the limit is ${REPORT_BYTES}`
    )
  }
  return report
}

/** Gives the model `present`: one short report, drawn by Quirky in the chat that asked for it. */
export const present = defineHarnessModule({
  id: 'present',
  start(bridge) {
    bridge.offerTool({
      name: 'present',
      label: 'Present a report',
      description:
        'Show the user a short report in this chat: a summary, then metrics, tables, comparisons, code, status lists or file maps. For a coding decision, review, plan or benchmark, pick its template. progress.v1 is a card of this request’s checks and delegated work that Quirky fills in and keeps current by itself. It only displays. It writes no files and brings back no reply.',
      promptSnippet: 'Show a short report with tables, metrics or comparisons in the chat',
      promptGuidelines: [
        'Use present once, when a table, comparison or set of numbers answers better than prose; use ordinary text otherwise.',
        'After present succeeds, do not repeat its summary or its contents.',
        'Show progress.v1 at most once per request, when checks or other agents will run for a while. Never call present or wait only to refresh it.'
      ],
      parameters: PRESENT_PARAMETERS,
      prepareArguments: withinLimit,
      onNameTaken: () =>
        bridge.showStatus('Reports are off: another tool here is already named present'),
      execute: (report, call) => publish(bridge, report, call)
    })
  }
})
