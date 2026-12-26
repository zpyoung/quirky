// What an agent extension uses to talk to the Quirky that runs the chat. Quirky holds everything
// that must last: the switches, the stored reports and the commands nobody has answered.

import type { ChangeImpactMessages } from './change-impact.js'
import type { CheckExpectation, CheckResult, VerificationChecklist } from './check-results.js'
import type { OwnershipMessages } from './change-ownership.js'
import type { DelegationMessages } from './delegation.js'
import type { LanguageToolsMessages } from './language-tools.js'
import type { ProjectKnowledgeMessages } from './project-knowledge.js'
import type { Known, TrajectoryUnknown } from './trajectory.js'

export type {
  KnowledgeCheckBar,
  KnowledgeKind,
  KnowledgeProposal,
  KnowledgeRefusal
} from './project-knowledge.js'

export type { OwnershipNews } from './change-ownership.js'
export type { DelegatedTaskRequest } from './delegation.js'

export type RunTotals = { runs: number; toolCalls: number; toolFailures: number }

/** One sanitized observation of the agent's work, which Quirky turns into a trajectory event. */
export type TrajectoryFact = {
  /** Names the fact within its session, the same however often it is sent. */
  name: string
  revision: number
  sequence: number
  observedAt: string
  /** The agent run it belongs to, or null outside any run. */
  run: number | null
  branch: Known<string>
  actor: 'agent' | 'unknown'
  span: string
  parentSpan: Known<string | null>
  missing: string[]
  /** The event's own fields, as `TrajectoryBody` defines them. */
  body: Record<string, unknown>
  /** What a tool call's event has no field for. */
  tool?: { input?: string | TrajectoryUnknown; errorClass?: TrajectoryToolErrorClass }
}

export type TrajectoryToolErrorClass =
  | 'blocked'
  | 'invalid_input'
  | 'unknown_tool'
  | 'nonzero_exit'
  | 'timeout'
  | 'cancelled'
  | 'not_found'
  | 'permission_denied'
  | 'other'

/** One model request, as the module that checked it saw it: names, counts and a digest. */
export type ContextRequestReport = {
  at: number
  digest: string | null
  copies: number
  stale: boolean
  windowTokens: number | null
  conversationTokens: number | null
  entries: { id: string; revision: string; count: number }[]
  /** Null for a part that couldn't be told apart in this provider's format. */
  parts: {
    system: number | null
    tools: number | null
    conversation: number | null
    pinned: number
  }
  tools: number | null
  projectFiles: { name: string; tokens: number; sent: boolean }[]
}

export type AgentManifestItem = { resourceId: string; kind: string; policy: 'required' | 'on-demand' | 'reference' | 'evidence' | 'human-only'; disposition: 'delivered' | 'handle-offered' | 'reference-only' | 'evidence'; revision: number; bindingRevision: number; deliveredBytes: number; readCostBytes: number; title?: string; handle?: string; evidence?: { id: string; revision: string; digest: string } }

/** What Project Resources resolved for this chat now. Unavailable is explicit, never empty. */
export type AgentManifestResult =
  | {
      status: 'available'
      items: AgentManifestItem[]
      unresolved: { resourceId: string; reason: string }[]
      checkedAt: number
    }
  | { status: 'unavailable' | 'denied' }

export type ToolSelectionTask = 'explore' | 'edit' | 'verify' | 'review'
/** No task means every tool the chat started with. Pinned tools stay whatever the task. */
export type ToolChoice = { task: ToolSelectionTask | null; pins: string[] }
/** Something the chat may read through Quirky. `id` only names it: Quirky checks every call. */
export type OfferedCapability = {
  id: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** Proof that a report is in the chat of `session`: one view, at revision `version`. */
export type ViewReceipt = {
  v: 1
  session: string
  viewId: string
  version: number
  template:
    | 'report.v1'
    | 'decision.v1'
    | 'review.v1'
    | 'behavior-review.v1'
    | 'plan.v1'
    | 'benchmark.v1'
    | 'progress.v1'
}
/** The question the rows of a report answer. It says what may be chosen, never what was. */
export type DecisionDescriptor = {
  v: 1
  /** How many options an answer may name. */
  choose: 'one' | 'many'
  question: string
  revision: string | null
  /** The rows a person can see. `needs` are options that have to be chosen as well. */
  options: { id: string; label: string; needs: string[] }[]
  recommended: string | null
  /** Rows that are not shown, so no answer covers them. */
  omitted: number
}
type PresentCall = { callId: string; report: unknown }

/** What Quirky still has of a tool call's output. `revision` is the SHA-256 of the text. Never
 *  another output in place of the one asked for: `expired` was kept once and is gone. */
export type RecalledOutput =
  | {
      operation: string
      tool: 'bash' | 'read'
      path: string | null
      revision: string
      state: 'kept'
      supersededBy: string | null
      from: number
      to: number
      lines: number
      text: string
    }
  | {
      operation: string
      tool: 'bash' | 'read'
      path: string | null
      revision: string
      state: 'expired'
    }
  | { state: 'unknown' }
  | {
      state: 'list'
      outputs: {
        operation: string
        tool: 'bash' | 'read'
        path: string | null
        revision: string
        lines: number
        expired: boolean
        superseded: boolean
      }[]
    }

/** The modules Quirky knows and what each one may say. A new module gets an entry here. */
export type HarnessModuleMessages = {
  'run-summary': {
    requests: { totals: { params: Record<string, never>; result: RunTotals } }
    events: { 'run-finished': { toolCalls: number; toolFailures: number; durationMs: number } }
    commands: { 'show-totals': { params: RunTotals; result: { shown: boolean } } }
  }
  /** Quirky decides which checks a change needs and how each went; a module reads that. */
  'check-plan': {
    requests: {
      checklist: {
        params: Record<string, never>
        result: { checklist: VerificationChecklist | null }
      }
      /** One check's results and what they must match, for `assessCheckResult`. */
      'check-evidence': {
        params: { checkId: string }
        result: { evidence: { expected: CheckExpectation; results: CheckResult[] } | null }
      }
    }
    /** Test files the agent worked on. Quirky picks the permitted check for each, if any. */
    events: { 'tests-linked': { paths: string[] } }
    commands: Record<never, never>
  }
  /** Quirky decides whether the agent may correct a failed check, at most once for each request of
   *  the person. A `correct` answer has used that up, whether or not the module gets it. */
  'check-correction': {
    requests: {
      decide: {
        /** The newest model calls of the chat that have a price, at most 1000. `at` is when each
         *  ended. Quirky adds up those of the request. */
        params: { calls: { at: number; costMicros: number }[] }
        result:
          | {
              action: 'correct'
              operationId: string
              remaining: number
              message: string
              /** What the request may still use. Past it, stop before the next model call. */
              budget: { workMs: number; costMicros: number }
            }
          | { action: 'finish'; reason: string; remaining: number; operationId: string | null }
      }
    }
    events: {
      progress: {
        operationId: string
        /** `started`: the model was sent it. `overtaken`: a message came first. `not-continued`: the
         *  run ended without it. The limits: it started, and then the request reached one. */
        state: 'started' | 'overtaken' | 'not-continued' | 'time-limit' | 'cost-limit'
      }
    }
    commands: Record<never, never>
  }
  trajectory: {
    requests: {
      /** Asked before anything is observed. */
      collection: {
        params: Record<string, never>
        result:
          | { open: false }
          | {
              open: true
              fingerprintKey: string
              /** The `context` version Quirky takes on an event. An older one rejects any. */
              contextVersion?: number | undefined
            }
      }
      capture: {
        /** `key` is the `trajectoryKeyDigest` of the key the facts were made with. Once Quirky has
         *  another, the answer is `open: false`, and `collection` gives the new one. */
        params: { epoch: string; key: string; lost: number; facts: TrajectoryFact[] }
        result: { open: false } | { open: true; lost: number }
      }
    }
    events: Record<never, never>
    commands: Record<never, never>
  }
  'shorter-output': {
    requests: {
      /** The compacted conversations this build was shown to handle. */
      terms: {
        params: Record<string, never>
        result: { nativeCompaction: boolean; signedCompaction: boolean }
      }
      /** One piece of an original, in order. The last one answers whether Quirky has it. */
      keep: {
        params: {
          operation: string
          tool: 'bash' | 'read'
          path: string | null
          revision: string
          supersededBy: string | null
          part: number
          parts: number
          text: string
        }
        result: { kept: boolean }
      }
      recall: {
        params: {
          operation?: string
          path?: string
          revision?: string
          from?: number
          to?: number
        }
        result: RecalledOutput
      }
    }
    events: { 'request-shortened': { outputs: number; characters: number; stopped: boolean } }
    commands: Record<never, never>
  }
  'pinned-context': {
    requests: {
      effective: {
        params: { windowTokens: number | null; conversationTokens: number | null }
        result: { text: string | null; entries: { id: string; revision: string }[] }
      }
      manifest: {
        params: Record<never, never>
        result: AgentManifestResult
      }
    }
    events: { 'request-sent': ContextRequestReport; manifest: AgentManifestResult }
    commands: Record<never, never>
  }
  'tool-selection': {
    requests: {
      plan: {
        params: {
          choice: ToolChoice | null
          loaded: string[]
          tools: { name: string; owner: 'pi' | 'extension' }[]
        }
        result: {
          choice: ToolChoice
          holdBack: string[]
          capabilities: OfferedCapability[]
          complete: boolean
          findable: boolean
        }
      }
      find: {
        params: { query: string; task: ToolSelectionTask | null; heldBack: string[] }
        result: {
          restore: string[]
          capabilities: OfferedCapability[]
          withheld: { name: string; reason: 'makes-changes' | 'too-large' }[]
          others: { name: string; description: string }[]
          complete: boolean
        }
      }
      invoke: {
        params: { id: string; input: Record<string, unknown>; toolCallId: string }
        result:
          | { kind: 'result'; text: string }
          | { kind: 'refused'; reason: 'not-granted' | 'changed' | 'failed'; message?: string }
      }
    }
    events: { chosen: ToolChoice }
    commands: Record<never, never>
  }
  present: {
    requests: {
      publish: {
        /** `ask` puts the choice the rows offer to the person. */
        params: { callId: string; report: unknown; ask?: boolean }
        result:
          /** With `asks` the report holds the question, and its answer is the person's next message.
           *  Without it nobody was asked, whatever `ask` said. */
          | { status: 'shown'; receipt: ViewReceipt; decision?: DecisionDescriptor; asks?: true }
          | { status: 'refused'; errors: { path: string; message: string }[] }
          /** Nothing was shown. `already` names the card this request has and won't get beside. */
          | { status: 'unavailable'; already?: string }
      }
      receipt: { params: PresentCall; result: { receipt: ViewReceipt | null; asks?: true } }
      /** What Quirky holds about the answers in a message of the person: what was chosen, what was
       *  not, and what changed since. Null when it holds none. `text` is at most 16,000 characters,
       *  and `at` is the message's own time. With `workedSince` the agent has gone on from the
       *  message, so Quirky repeats what it said before that. */
      answer: {
        params: { text: string; at: number | null; workedSince: boolean }
        result: { text: string | null }
      }
    }
    events: Record<never, never>
    commands: Record<never, never>
  }
  'language-tools': LanguageToolsMessages
  /** Quirky reads the file itself while Pi waits on each side of an edit. No contents are sent. */
  'edit-versions': {
    requests: {
      before: {
        params: { callId: string; tool: 'edit' | 'write'; path: string }
        result: { saved: boolean }
      }
      /** `held` says whether Pi still waited when `before` was answered. */
      after: { params: { callId: string; held: boolean }; result: { saved: boolean } }
    }
    events: Record<never, never>
    commands: Record<never, never>
  }
  'change-impact': ChangeImpactMessages
  delegation: DelegationMessages
  ownership: OwnershipMessages
  'project-knowledge': ProjectKnowledgeMessages
}

/** How a person set a module. `cards` says when the agent may show one: never, when the person asks,
 *  or by itself, at most one for each request. */
export type HarnessModuleSettings = {
  present: { cards: 'text' | 'on-request' | 'automatic' }
}

/** The Pi events a module may listen to, with the fields it may rely on. */
export type PiHookEvents = {
  before_agent_start: object
  agent_start: object
  agent_settled: { aborted?: boolean }
  /** Before a tool runs. Pi waits up to three seconds for a promise the listener returns. */
  tool_call: PiToolCall & { input?: unknown }
  /** After a tool ran. Pi waits as for `tool_call`; a call it refused or stopped has none. */
  tool_result: PiToolCall & { isError?: boolean }
  tool_execution_start: PiToolCall & { args?: unknown }
  tool_execution_update: PiToolCall
  tool_execution_end: PiToolCall & { isError: boolean; result?: unknown; durationMs?: number }
  message_start: { message: object }
  message_update: { message: object }
  message_end: { message: object }
  /** One model answer and the tools it called, before the next model call. */
  turn_end: { toolResults: readonly object[] }
  /** One model request's messages, as modules before this one left them. */
  context: { messages: readonly object[] }
  /** The request's body in the provider's own shape, as modules before this one left it. */
  before_provider_request: { payload: unknown }
  session_tree: object
  session_compact: { compactionEntry: object; reason?: string }
  session_compact_failed: { reason?: string; aborted?: boolean }
}

/** `parentToolCallId` is set when another tool made the call. */
export type PiToolCall = { toolCallId: string; toolName: string; parentToolCallId?: string }

/** The parts of Pi's own context a listener may read. */
export type PiHookContext = {
  signal?: AbortSignal
  /** Whether a message waits for the run. */
  hasPendingMessages?(): boolean
  /** Ends the run, as a person's stop does. */
  abort?(): void
  /** The folder the chat works in. */
  cwd?: string
  sessionManager: {
    getLeafId(): string | null
    getEntry(id: string): { id: string; parentId: string | null } | undefined
    getEntries(): readonly { id: string; parentId: string | null }[]
  }
}

/** The Pi hooks that wait for an answer, with the fields a module may rely on. An answer changes
 *  what the model is sent or what a tool does, so only a module Quirky knows to write uses them. */
export type PiAnsweredHooks = {
  before_agent_start: {
    event: {
      systemPrompt: string
      /** The person's message; absent when something else started the run. */
      prompt?: string
      systemPromptOptions?: { contextFiles?: readonly { path: string; content: string }[] }
    }
    answer: { systemPrompt: string }
  }
  /** One model request's messages. The answer replaces them for that request and is never saved. */
  context: { event: { messages: readonly object[] }; answer: { messages: object[] } }
  /** One model answer and the tools it called, before the next model call. `entries` are what other
   *  extensions asked Pi to save so far. */
  turn_end: {
    event: { outcome: string; entries: readonly object[] }
    answer: { entries: object[] }
  }
  /** The last moment a run can still go on. `entries` and `continue` are what other extensions
   *  asked for so far; Pi doesn't run it after a stop. */
  agent_before_settle: {
    event: { outcome: string; entries: readonly object[]; continue: boolean }
    answer: { entries: object[]; continue: boolean }
  }
  /** The request's final body, in the provider's own shape. */
  before_provider_request: { event: { payload: unknown }; answer: unknown }
  /** A finished message. The answer replaces it, in the saved conversation too. */
  message_end: { event: { message: object }; answer: { message: object } }
}

/** Pi's own facts about the run a hook belongs to; null for what it doesn't know. */
export type PiRunFacts = {
  workspace: string
  windowTokens: number | null
  conversationTokens: number | null
  /** Whether a message of the person waits for this run, as of the call. */
  messageWaiting(): boolean
}

export type PiTextResult = { content: { type: 'text'; text: string }[]; details?: unknown }

export type PiToolDefinition = {
  name: string
  label: string
  description: string
  /** A JSON schema. */
  parameters: Record<string, unknown>
  promptSnippet?: string
  promptGuidelines?: string[]
  /** False registers the tool without showing it to the model. */
  defaultActive?: boolean
  annotations?: { readOnlyHint?: boolean }
  /** Active tools left out of requests while this one is active. They still run, and Pi forgets
   *  about it when the extension is gone. */
  prepareLoadout?(): { descriptions: Record<string, string>; hiddenDeclarations: string[] }
  /** Throw to report a failure. `toolCallId` is `<parent>/<n>` when another tool made the call. */
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<PiTextResult>
}

/** Pi's own way to register tools and choose which ones are on. Unlike `on`, nothing here stops by
 *  itself when the module is turned off. */
export type PiTools = {
  registerTool(tool: PiToolDefinition): void
  registerCommand(
    name: string,
    command: {
      description: string
      handler(
        args: string,
        context: { ui: { notify(message: string, type?: 'info' | 'warning' | 'error'): void } }
      ): Promise<void>
    }
  ): void
  getActiveTools(): string[]
  getAllTools(): { name: string; sourceInfo: { source: string; path: string } }[]
  /** Pi writes this into the session, so it outlasts the extension. */
  setActiveTools(names: string[]): void
}

/** A tool the model may call while its module is on. */
export type HarnessTool = {
  name: string
  label: string
  /** A function is asked again whenever Quirky says how the module is set, so rules that depend on
   *  that belong here: Pi may leave guidelines out of the run that a tool is added in. */
  description: string | (() => string)
  /** One line for the list of tools in the system prompt. */
  promptSnippet?: string
  /** Rules for the system prompt; each has to name the tool. */
  promptGuidelines?: string[]
  /** JSON Schema. Pi checks a call against it first. */
  parameters: object
  /** Runs before that check; what it throws is the answer the model gets. */
  prepareArguments?(raw: unknown): unknown
  /** Asked as each run starts; false leaves the tool out until a run where it isn't. */
  isUseful?(): boolean
  /** Whether a task the person picks may hold it back. */
  isOptional?: boolean | (() => boolean)
  /** Tools of plugins that this one asks for the model, by the names a chat finds them under. While
   *  it is offered, `tool-selection` doesn't add them too. */
  covers?: readonly string[]
  /** Another tool had this name when a run started and keeps it, so this one was not added. */
  onNameTaken(): void
  execute(params: unknown, call: HarnessToolCall): Promise<HarnessToolResult>
}

export type HarnessToolCall = {
  /** The same for as long as this call lasts, whatever happens to the connection. */
  toolCallId: string
  /** Aborted when the person stops the run. */
  signal: AbortSignal | undefined
  /** This tool's calls in earlier messages, oldest first. One that never ended has no `details`. One
   *  that a compaction took from what the model is sent isn't `isInContext`. */
  earlierCalls(): {
    toolCallId: string
    params: unknown
    details: unknown
    isInContext: boolean
  }[]
}

/** `details` is kept in Pi's session; the model sees only `text`. */
export type HarnessToolResult = { text: string; details: unknown; isError?: boolean }

/** `code` is what Quirky answered, such as `module-off`, `expired` or `disconnected`. */
export declare class HarnessBridgeError extends Error {
  constructor(code: string, message?: string)
  readonly code: string
}

export type HarnessModuleBridge<Id extends keyof HarnessModuleMessages> = {
  /** Listens to Pi while the module is on. A listener that throws never reaches Pi. */
  on<Name extends keyof PiHookEvents>(
    name: Name,
    listener: (event: PiHookEvents[Name], context: PiHookContext) => void | Promise<void>
  ): void
  /** Pi's agent runs so far, counted as Quirky counts them; the current one has this number. */
  runs(): number
  /** How the person set the module now; undefined until Quirky says so, and from an older one. */
  settings(): Id extends keyof HarnessModuleSettings
    ? HarnessModuleSettings[Id] | undefined
    : undefined
  /** The names of the tools Pi has registered. */
  toolNames(): string[]
  /** Answers a Pi hook while the module is on. Pi waits for it, and goes on as if there were no
   *  handler when it throws or answers nothing. */
  hook<Name extends keyof PiAnsweredHooks>(
    name: Name,
    handler: (
      event: PiAnsweredHooks[Name]['event'],
      run: PiRunFacts
    ) => PiAnsweredHooks[Name]['answer'] | void | Promise<PiAnsweredHooks[Name]['answer'] | void>
  ): void
  /** Resolves when Quirky has first answered and the modules are set up, or after three seconds.
   *  The first message waits for this by itself. */
  ready(): Promise<void>
  /** Runs each time Quirky connects and the module is on, a reload included, and when a person
   *  turns the module back on. Pi waits up to three seconds for a promise a listener returns, here
   *  and in `on`, so what it sets up is there for the next message. A message is held that long for
   *  all modules together, hooks included. */
  onConnected(listener: () => void | Promise<void>): void
  /** Runs when the module is turned off: drop what you hold, since you won't hear Pi until it is on
   *  again. Its status line is already cleared. It runs again if Pi goes to another branch meanwhile,
   *  since that brings back the tools that were on there. */
  onTurnedOff(listener: () => void): void
  /** Does what Quirky asks. A command that arrives twice is done once and answered twice. */
  onCommand<Name extends keyof HarnessModuleMessages[Id]['commands']>(
    name: Name,
    run: (
      params: HarnessModuleMessages[Id]['commands'][Name] extends { params: infer P } ? P : never,
      /** Aborted at Quirky's deadline or when the connection ends. */
      signal: AbortSignal
    ) =>
      | (HarnessModuleMessages[Id]['commands'][Name] extends { result: infer R } ? R : never)
      | Promise<HarnessModuleMessages[Id]['commands'][Name] extends { result: infer R } ? R : never>
  ): void
  /** Asks Quirky something. Rejects with a `HarnessBridgeError` when no answer comes. */
  request<Name extends keyof HarnessModuleMessages[Id]['requests']>(
    name: Name,
    params: HarnessModuleMessages[Id]['requests'][Name] extends { params: infer P } ? P : never,
    options?: { timeoutMs?: number; signal?: AbortSignal | undefined }
  ): Promise<HarnessModuleMessages[Id]['requests'][Name] extends { result: infer R } ? R : never>
  /** Reports a fact for Quirky to store. It is sent again until Quirky says it is stored; one that
   *  waits too long, or is refused, shows in the chat's status strip. */
  report<Name extends keyof HarnessModuleMessages[Id]['events']>(
    name: Name,
    payload: HarnessModuleMessages[Id]['events'][Name]
  ): void
  /** The module's one object that outlives a reload of the extension, made on first use. */
  keep<State>(create: () => State): State
  /** Gives the model a tool from the next run on, and takes it away while the module is off. Call it
   *  from `start`. A tool another extension adds later under the same name stays hidden until Pi
   *  starts without this one: Pi doesn't say that it was added. */
  offerTool(tool: HarnessTool): void
  /** The names of the tools that modules which are on gave to `offerTool`, except one that another
   *  extension already had. */
  offeredTools(): string[]
  /** Those of `offeredTools` that a task may hold back. */
  optionalTools(): string[]
  /** The offered tool that already asks this plugin tool for the model, or null. */
  coveringTool(name: string): string | null
  /** A line in the chat's status strip; null clears it. Showing one sends Quirky no message, and
   *  does nothing while the module is off. */
  showStatus(text: string | null): void
  tools: PiTools
}

export type HarnessModule<Id extends keyof HarnessModuleMessages> = {
  id: Id
  start(bridge: HarnessModuleBridge<Id>): void
}

export declare function defineHarnessModule<Id extends keyof HarnessModuleMessages>(
  module: HarnessModule<Id>
): HarnessModule<Id>

/** The extension's default export. Outside Quirky it does nothing. */
export declare function harnessExtension(
  modules: readonly {
    [Id in keyof HarnessModuleMessages]: HarnessModule<Id>
  }[keyof HarnessModuleMessages][]
): (pi: unknown) => void
