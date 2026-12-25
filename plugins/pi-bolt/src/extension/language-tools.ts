import {
  defineHarnessModule,
  type HarnessModule,
  type HarnessModuleMessages,
  type HarnessTool,
  type HarnessToolCall
} from '@quirky/plugin-sdk/harness-bridge'
import {
  checkResult,
  navigationResult,
  newErrorsLine,
  unreachableResult
} from './language-answer-text'
import { amount, list, matching, member, text } from './pi-event-values'

type Bridge = Parameters<HarnessModule<'language-tools'>['start']>[0]
type Requests = HarnessModuleMessages['language-tools']['requests']
type Kind = Requests['ask']['params']['kind']

/** A server that starts for the first question reads the whole project. */
const ANSWER_MS = 28_000
/** Pi holds an edit no longer than three seconds, and a later copy would be of the edited file. */
const BEFORE_EDIT_MS = 2_500
const USEFUL_MS = 2_500
const DEBOUNCE_MS = 500
const FILES_CHECKED = 8
const WRITES_A_FILE = new Set(['edit', 'write'])
const ONLY_READS = new Set(['read', 'grep', 'find', 'ls'])
/** Files whose text decides what the compiler says. */
const COMPILER_INPUT = /\.(?:[cm]?[jt]sx?|json)$/i
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i

const DIAGNOSTICS = 'quirky_diagnostics'
const NAVIGATION: readonly (Pick<HarnessTool, 'name' | 'label' | 'description'> & {
  kind: Kind
})[] = [
  {
    kind: 'symbol',
    name: 'quirky_symbol',
    label: 'Symbol',
    description:
      'Shows the type, signature and documentation of a name in TypeScript or JavaScript.'
  },
  {
    kind: 'definition',
    name: 'quirky_definition',
    label: 'Definition',
    description: 'Finds where a name in TypeScript or JavaScript is defined.'
  },
  {
    kind: 'references',
    name: 'quirky_references',
    label: 'References',
    description:
      'Finds every use of a name in TypeScript or JavaScript, without other things of that name.'
  },
  {
    kind: 'implementations',
    name: 'quirky_implementations',
    label: 'Implementations',
    description: 'Finds what implements an interface, abstract class or method in TypeScript.'
  }
]

const PLACE = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 4000, description: 'The file' },
    line: { type: 'integer', minimum: 1, description: 'The line the name is on, from 1' },
    symbol: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
      description: 'The name as it stands on that line'
    },
    column: { type: 'integer', minimum: 1, description: 'Its column from 1, instead of symbol' },
    version: {
      type: 'string',
      pattern: '^[a-f0-9]{8,64}$',
      description: 'Answer only if the file still has this version'
    }
  },
  required: ['path', 'line']
}

/** The file as Quirky takes it: Pi drops a leading @ and reads the rest from the chat's folder. */
function fullPath(path: string, workspace: string): string {
  const named = path.replace(/^@/, '')
  return /^(?:\/|~\/)/.test(named) ? named : `${workspace}/${named}`
}

class LanguageTools {
  private workspace = ''
  private isUseful = false
  /** Edits under way that a check should follow, by tool call. */
  private readonly edits = new Map<string, { isScript: boolean }>()
  private pending: ReturnType<typeof setTimeout> | undefined
  private checking: AbortController | null = null
  /** Outlives a reload, as the originals that Quirky keeps do. `missed` once a file may have changed
   *  after the first of them without one of its own. */
  private readonly originals: { any: boolean; missed: boolean }

  constructor(private readonly bridge: Bridge) {
    this.originals = bridge.keep(() => ({ any: false, missed: false }))
  }

  start(): void {
    const { bridge } = this
    const shared = {
      isOptional: true,
      isUseful: () => this.isUseful
    }
    for (const { kind, ...tool } of NAVIGATION) {
      bridge.offerTool({
        ...tool,
        ...shared,
        promptSnippet: tool.description,
        promptGuidelines: [
          `Prefer ${tool.name} to grep for names in TypeScript and JavaScript; use grep for other languages and when it can’t answer.`
        ],
        parameters: PLACE,
        onNameTaken: () => this.nameTaken(tool.name),
        execute: (params, call) => this.navigate(kind, params, call)
      })
    }
    bridge.offerTool({
      name: DIAGNOSTICS,
      label: 'Diagnostics',
      description:
        'Checks TypeScript and JavaScript files for compiler errors, and says which are new since your edits.',
      ...shared,
      promptSnippet: 'Check edited TypeScript and JavaScript for new compiler errors',
      promptGuidelines: [
        `Call ${DIAGNOSTICS} once after a set of edits to TypeScript or JavaScript, not after each one. It doesn’t replace the project’s own checks.`
      ],
      parameters: {
        type: 'object',
        properties: {
          paths: {
            type: 'array',
            items: { type: 'string', minLength: 1, maxLength: 4000 },
            maxItems: FILES_CHECKED,
            description: 'The files to check; without it, those you edited in this chat'
          }
        }
      },
      onNameTaken: () => this.nameTaken(DIAGNOSTICS),
      execute: (params, call) => this.diagnose(params, call)
    })

    bridge.onConnected(() => this.askUseful())
    bridge.onTurnedOff(() => {
      // Edits made while the module is off go by unseen.
      this.originals.missed = true
      this.edits.clear()
      this.cancelCheck()
    })
    bridge.on('before_agent_start', (_event, { cwd }) => {
      this.workspace = cwd ?? this.workspace
    })
    bridge.on('tool_call', ({ toolCallId, toolName, input }, { cwd }) => {
      const path = text(member(input, 'path'))
      if (WRITES_A_FILE.has(toolName) && path && COMPILER_INPUT.test(path)) {
        this.edits.set(toolCallId, { isScript: SCRIPT_FILE.test(path) })
        return this.beforeEdit(fullPath(path, cwd ?? this.workspace))
      }
      this.noteOtherChange(toolName)
      return undefined
    })
    bridge.on('tool_execution_end', ({ toolCallId, toolName, isError }) => {
      // Again, for a command that was already running when the first original was kept.
      this.noteOtherChange(toolName)
      const edit = this.edits.get(toolCallId)
      this.edits.delete(toolCallId)
      if (edit && !isError) {
        this.isUseful ||= edit.isScript
        this.checkSoon()
      }
    })
    bridge.on('agent_settled', ({ aborted }) => {
      if (aborted) {
        this.edits.clear()
        this.cancelCheck()
      }
      if (!this.isUseful) {
        // Not returned: the next message is soon enough.
        void this.askUseful()
      }
    })
  }

  private nameTaken(name: string): void {
    this.bridge.showStatus(`${name} is missing: another tool here already has that name`)
  }

  private async askUseful(): Promise<void> {
    try {
      const { useful } = await this.bridge.request('useful', {}, { timeoutMs: USEFUL_MS })
      this.isUseful ||= useful
    } catch {
      // Not knowing is no reason to leave the tools out: they say themselves what they can't do.
      this.isUseful = true
    }
  }

  /** A shell command, or a tool nobody here knows, can change any file. */
  private noteOtherChange(tool: string): void {
    const isKnown =
      WRITES_A_FILE.has(tool) ||
      ONLY_READS.has(tool) ||
      tool.startsWith('quirky_') ||
      this.bridge.offeredTools().includes(tool)
    this.originals.missed ||= this.originals.any && !isKnown
  }

  private async beforeEdit(path: string): Promise<void> {
    this.originals.any = true
    try {
      await this.bridge.request('before-edit', { path }, { timeoutMs: BEFORE_EDIT_MS })
    } catch {
      this.originals.missed = true
    }
  }

  private checkSoon(): void {
    this.cancelCheck()
    this.pending = setTimeout(() => void this.check(), DEBOUNCE_MS)
  }

  /** A check of files that have changed again says nothing any more. */
  private cancelCheck(): void {
    clearTimeout(this.pending)
    this.checking?.abort()
    this.checking = null
  }

  private async check(): Promise<void> {
    const checking = new AbortController()
    this.checking = checking
    let line: string | null = null
    try {
      line = newErrorsLine(
        await this.bridge.request(
          'check',
          { paths: [], missedEdits: this.originals.missed, automatic: true },
          { timeoutMs: ANSWER_MS, signal: checking.signal }
        )
      )
    } catch {
      // The agent's own call says why; an old line about newer files would be wrong.
    }
    if (this.checking === checking) {
      this.checking = null
      this.bridge.showStatus(line)
    }
  }

  private async navigate(kind: Kind, params: unknown, { signal }: HarnessToolCall) {
    try {
      const answer = await this.bridge.request(
        'ask',
        {
          kind,
          path: fullPath(text(member(params, 'path')) ?? '', this.workspace),
          line: amount(member(params, 'line')) ?? 1,
          column: amount(member(params, 'column')),
          symbol: text(member(params, 'symbol')),
          version: matching(member(params, 'version'), /^[a-f0-9]{8,64}$/)
        },
        { timeoutMs: ANSWER_MS, signal }
      )
      return navigationResult(kind, answer)
    } catch (error) {
      signal?.throwIfAborted()
      return unreachableResult(error)
    }
  }

  private async diagnose(params: unknown, { signal }: HarnessToolCall) {
    const paths = list(member(params, 'paths')).flatMap((path) => text(path) ?? [])
    try {
      return checkResult(
        await this.bridge.request(
          'check',
          {
            paths: paths.map((path) => fullPath(path, this.workspace)),
            missedEdits: this.originals.missed,
            automatic: false
          },
          { timeoutMs: ANSWER_MS, signal }
        )
      )
    } catch (error) {
      signal?.throwIfAborted()
      return unreachableResult(error)
    }
  }
}

/** Gives the model Quirky's language servers as five tools that only read, and checks what the agent
 *  edits a moment after it stops. */
export const languageTools = defineHarnessModule({
  id: 'language-tools',
  start: (bridge) => new LanguageTools(bridge).start()
})
