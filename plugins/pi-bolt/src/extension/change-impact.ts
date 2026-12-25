import {
  defineHarnessModule,
  HarnessBridgeError,
  type HarnessModule,
  type HarnessModuleMessages,
  type HarnessToolCall,
  type HarnessToolResult
} from '@quirky/plugin-sdk/harness-bridge'
import {
  counted,
  detailText,
  impactText,
  limitationText,
  moreText,
  STATUS_WITHOUT,
  usesText,
  type Definitions
} from './change-impact-text'
import { EditedFileOriginals, fullPath } from './edited-file-originals'
import { amount, member, text } from './pi-event-values'
import { sha256 } from './text-digest'

type Bridge = Parameters<HarnessModule<'change-impact'>['start']>[0]
type Requests = HarnessModuleMessages['change-impact']['requests']
type Question = Requests['ask']['params']['question']
type Answer = Requests['ask']['result']
type Found = Extract<Answer, { status: 'ok' }>
type Problems = Requests['problems']['result']

const ANSWER_MS = 29_000
/** A first index of a large workspace takes several questions. */
const INDEXING_MS = 120_000
const AVAILABLE_MS = 2_500
const FILES_CHECKED = 8
const CALLS_LOOKED_UP = 3
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i

const IMPACT = 'quirky_change_impact'
const TRACE = 'quirky_trace_flow'
/** As tool selection would name them. */
const PLUGIN_TOOLS: Record<Question, string> = {
  change_impact: 'quirky__code-intelligence__change_impact',
  trace_flow: 'quirky__code-intelligence__trace_flow'
}

const short = (description: string, maxLength = 500) => ({
  type: 'string',
  minLength: 1,
  maxLength,
  description
})
const parameters = (withoutStart: string) => ({
  type: 'object',
  properties: {
    path: short(`The file to start from${withoutStart}`, 4000),
    symbol: short('A name in that file, such as save or Store.save; without it, all it exports'),
    contract: {
      type: 'object',
      description: 'Start from a message instead of a file',
      properties: {
        transport: short('Such as electron-ipc, runtime-rpc, event or plugin-request', 64),
        name: short('The channel, method, event or operation'),
        provider: short('The plugin that answers, for a plugin request'),
        version: { type: 'integer', minimum: 1 }
      },
      required: ['transport', 'name']
    },
    cursor: short('Goes on with an earlier answer', 64),
    step: {
      type: 'string',
      pattern: '^[a-f0-9]{8,64}$',
      description: 'Shows everything one step of an earlier answer rests on'
    },
    repeat: {
      type: 'boolean',
      description: 'Gives an answer in full that you were told is the same'
    }
  }
})

const result = (answer: string, details: unknown): HarnessToolResult => ({ text: answer, details })

class ChangeImpact {
  private workspace = ''
  /** Null until Quirky has said whether a plugin can answer. */
  private standing: Requests['available']['result'] | null = null
  private readonly originals: EditedFileOriginals

  constructor(private readonly bridge: Bridge) {
    this.originals = new EditedFileOriginals(
      bridge,
      bridge.keep(() => ({ any: false, missed: false }))
    )
  }

  start(): void {
    const { bridge } = this
    const offer = (question: Question, name: string, label: string, about: string, rule: string) =>
      bridge.offerTool({
        name,
        label,
        description: about,
        promptSnippet: about,
        promptGuidelines: [rule],
        parameters: parameters(
          question === 'change_impact' ? '; without a start, what you edited in this chat' : ''
        ),
        isOptional: true,
        isUseful: () => this.standing?.status === 'ready',
        covers: [PLUGIN_TOOLS[question]],
        onNameTaken: () =>
          bridge.showStatus(`${name} is missing: another tool here already has that name`),
        execute: (params, call) => this.answer(question, params, call)
      })
    offer(
      'change_impact',
      IMPACT,
      'Change impact',
      'Finds the code, tests and checks that depend on a function, type or message, or on what you edited, across the app.',
      `Call ${IMPACT} once after you changed what other files use, and before you decide which tests to run. What it lists is a suggestion, not a test result.`
    )
    offer(
      'trace_flow',
      TRACE,
      'Trace a flow',
      'Follows a function or message to the code that handles it, across processes and plugins.',
      `Prefer ${TRACE} to reading file after file when you follow a call across processes.`
    )
    bridge.onConnected(() => this.askAvailable())
    bridge.onTurnedOff(() => this.originals.lostSight())
    bridge.on('before_agent_start', (_event, { cwd }) => {
      this.workspace = cwd ?? this.workspace
    })
    bridge.on('tool_call', ({ toolName, input }, { cwd }) => {
      const path = text(member(input, 'path'))
      if (this.originals.isEdit(toolName, path)) {
        return this.originals.keep(fullPath(path, cwd ?? this.workspace))
      }
      this.originals.noteOtherChange(toolName)
      return undefined
    })
    bridge.on('tool_execution_end', ({ toolName }) => this.originals.noteOtherChange(toolName))
    // Not returned: a grant given or taken back shows at the next message, and every call asks again.
    bridge.on('agent_settled', () => void this.askAvailable())
  }

  private async askAvailable(): Promise<void> {
    try {
      this.standing = await this.bridge.request('available', {}, { timeoutMs: AVAILABLE_MS })
    } catch {
      // Without an answer nothing is known to have changed.
      return
    }
    const { standing } = this
    this.bridge.showStatus(
      standing.status === 'unavailable' ? (STATUS_WITHOUT[standing.reason] ?? null) : null
    )
  }

  private async answer(
    question: Question,
    params: unknown,
    call: HarnessToolCall
  ): Promise<HarnessToolResult> {
    const { signal } = call
    const [cursor, step] = [text(member(params, 'cursor')), text(member(params, 'step'))]
    try {
      if (cursor) {
        const page = await this.bridge.request('more', { cursor }, { timeoutMs: ANSWER_MS, signal })
        return result(moreText(page), page)
      }
      if (step) {
        const found = await this.bridge.request(
          'expand',
          { step },
          { timeoutMs: ANSWER_MS, signal }
        )
        return result(detailText(found), found)
      }
      const start = this.startOf(params)
      const answer = await this.ask(question, start, signal)
      if (answer.status !== 'ok') {
        return await this.fallback(answer, start, signal)
      }
      return await this.told(question, answer, params, call)
    } catch (error) {
      signal?.throwIfAborted()
      const code = error instanceof HarnessBridgeError ? error.code : 'failed'
      return result(limitationText({ status: 'unreachable', code }), {
        status: 'unreachable',
        code
      })
    }
  }

  private startOf(params: unknown): Requests['ask']['params']['start'] {
    const contract = member(params, 'contract')
    const [transport, name] = [text(member(contract, 'transport')), text(member(contract, 'name'))]
    if (transport && name) {
      return {
        transport,
        name,
        provider: text(member(contract, 'provider')),
        version: amount(member(contract, 'version'))
      }
    }
    const path = text(member(params, 'path'))
    return path
      ? { path: fullPath(path, this.workspace), symbol: text(member(params, 'symbol')) }
      : null
  }

  /** What a call asked, to tell whether another one asked the same. */
  private questionIn(params: unknown): string {
    const [cursor, step] = [member(params, 'cursor'), member(params, 'step')]
    return JSON.stringify([this.startOf(params), cursor, step])
  }

  private async ask(
    question: Question,
    start: Requests['ask']['params']['start'],
    signal: AbortSignal | undefined
  ): Promise<Answer> {
    const until = Date.now() + INDEXING_MS
    let answer: Answer
    do {
      answer = await this.bridge.request(
        'ask',
        { question, start, missedEdits: this.originals.missed },
        { timeoutMs: ANSWER_MS, signal }
      )
    } while (answer.status === 'building' && Date.now() < until)
    return answer
  }

  /** The answer with what the compiler says about it, or a line if the model has just that already. */
  private async told(
    question: Question,
    answer: Found,
    params: unknown,
    { signal, earlierCalls }: HarnessToolCall
  ): Promise<HarnessToolResult> {
    const problems = this.originals.any ? await this.problemsIn(answer, signal) : null
    const definitions = await this.definitionsOf(answer, signal)
    const whole = impactText(question, answer, problems, definitions)
    // An ID and the index change with every edit, also with one that leaves the answer as it was.
    const digest = await sha256(whole.replaceAll(/\[[a-f0-9]{12}\]|index [a-f0-9]{12,}/g, ''))
    const { steps, tests, cursor, generation } = answer
    const details = {
      status: 'ok',
      digest,
      generation,
      cursor,
      steps: steps.map(({ id }) => id),
      tests: tests.map(({ step, path }) => ({ step, path })),
      answer
    }
    const asked = earlierCalls().filter(
      (one) => one.isInContext && this.questionIn(one.params) === this.questionIn(params)
    )
    // Only the last answer still holds, and only if its text is one the model still has.
    const isSame = ({ details: kept }: (typeof asked)[number]) => member(kept, 'digest') === digest
    const sinceOther = asked.slice(asked.findLastIndex((one) => !isSame(one)) + 1)
    const last = sinceOther.some(({ details: kept }) => member(kept, 'answer'))
      ? sinceOther.at(-1)
      : undefined
    const isSameIndex = member(last?.details, 'generation') === generation
    const next = cursor
      ? `\n${answer.remaining} more steps: call again with cursor "${cursor}".`
      : ''
    if (last && member(params, 'repeat') !== true) {
      return result(
        `Still the same as your last ${question === 'change_impact' ? IMPACT : TRACE} answer for this: ${counted(steps.length, 'step')} and ${counted(tests.length, 'likely test file')}.${isSameIndex ? '' : ' The code changed since, so its step IDs and cursor no longer work.'} Set repeat to true to get it in full.${next}`,
        { ...details, answer: null }
      )
    }
    return result(whole + next, details)
  }

  /** New compiler errors in the code that depends on an edit, nearest first. */
  private async problemsIn(
    { steps, contracts }: Found,
    signal: AbortSignal | undefined
  ): Promise<Problems | null> {
    const paths = new Set(
      [
        ...steps.flatMap(({ at, direction }) => (at && direction !== 'start' ? [at.path] : [])),
        ...contracts.map(({ path }) => path)
      ].filter((path) => SCRIPT_FILE.test(path))
    )
    if (paths.size === 0) {
      return null
    }
    try {
      const checked = await this.bridge.request(
        'problems',
        { paths: [...paths].slice(0, FILES_CHECKED), missedEdits: this.originals.missed },
        { timeoutMs: ANSWER_MS, signal }
      )
      return { ...checked, unchecked: Math.max(0, paths.size - FILES_CHECKED) }
    } catch {
      signal?.throwIfAborted()
      return { files: [], unchecked: paths.size }
    }
  }

  /** What the language server says about calls that the index can't pin to one target. */
  private async definitionsOf(
    { steps }: Found,
    signal: AbortSignal | undefined
  ): Promise<Definitions> {
    const unproven = steps.filter(
      ({ status, before, kind }) =>
        status !== 'resolved' && !before && (kind === 'call' || kind === 'may_dispatch')
    )
    const definitions: Definitions = new Map()
    for (const { id, cited, names } of unproven.slice(0, CALLS_LOOKED_UP)) {
      if (cited && names) {
        const { path, line } = cited
        try {
          definitions.set(
            id,
            await this.bridge.request(
              'navigate',
              { kind: 'definition', path, line, symbol: names },
              { timeoutMs: ANSWER_MS, signal }
            )
          )
        } catch {
          signal?.throwIfAborted()
        }
      }
    }
    return definitions
  }

  /** Says what is missing, and what the language server knows about the name without an index. */
  private async fallback(
    answer: Exclude<Answer, Found>,
    start: Requests['ask']['params']['start'],
    signal: AbortSignal | undefined
  ): Promise<HarnessToolResult> {
    const limitation = limitationText(answer)
    if (answer.status === 'building' || !start || !('path' in start) || !start.symbol) {
      return result(limitation, answer)
    }
    const uses = await this.bridge
      .request(
        'navigate',
        {
          kind: 'references',
          path: start.path,
          symbol: start.symbol.split('.').at(-1) ?? start.symbol
        },
        { timeoutMs: ANSWER_MS, signal }
      )
      .catch(() => null)
    signal?.throwIfAborted()
    const found = uses && usesText(uses)
    return result(found ? `${limitation}\n\n${found}` : limitation, { ...answer, uses })
  }
}

/** Lets the model ask what depends on a change. A granted plugin holds the index, and Quirky asks it
 *  for the chat's own workspace. */
export const changeImpact = defineHarnessModule({
  id: 'change-impact',
  start: (bridge) => new ChangeImpact(bridge).start()
})
