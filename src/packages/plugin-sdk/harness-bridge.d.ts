// What an agent extension uses to talk to the Quirky that runs the chat. Quirky holds everything
// that must last: the switches, the stored reports and the commands nobody has answered.

export type RunTotals = { runs: number; toolCalls: number; toolFailures: number }

/** Proof that a report is in the chat of `session`: one view, at revision `version`. */
export type ViewReceipt = {
  v: 1
  session: string
  viewId: string
  version: number
  template: 'report.v1'
}
type PresentCall = { callId: string; report: unknown }

/** The modules Quirky knows and what each one may say. A new module gets an entry here. */
export type HarnessModuleMessages = {
  'run-summary': {
    requests: { totals: { params: Record<string, never>; result: RunTotals } }
    events: { 'run-finished': { toolCalls: number; toolFailures: number; durationMs: number } }
    commands: { 'show-totals': { params: RunTotals; result: { shown: boolean } } }
  }
  present: {
    requests: {
      publish: {
        params: PresentCall
        result:
          | { status: 'shown'; receipt: ViewReceipt }
          | { status: 'refused'; errors: { path: string; message: string }[] }
          | { status: 'unavailable' }
      }
      receipt: { params: PresentCall; result: { receipt: ViewReceipt | null } }
    }
    events: Record<never, never>
    commands: Record<never, never>
  }
}

/** The Pi events a module may listen to, with the fields it may rely on. */
export type PiHookEvents = {
  agent_start: object
  agent_settled: object
  tool_execution_end: { toolCallId: string; toolName: string; isError: boolean }
}

/** A tool the model may call while its module is on. */
export type HarnessTool = {
  name: string
  label: string
  description: string
  /** One line for the list of tools in the system prompt. */
  promptSnippet?: string
  /** Rules for the system prompt; each has to name the tool. */
  promptGuidelines?: string[]
  /** JSON Schema. Pi checks a call against it first. */
  parameters: object
  /** Runs before that check; what it throws is the answer the model gets. */
  prepareArguments?(raw: unknown): unknown
  /** Another tool had this name when a run started and keeps it, so this one was not added. */
  onNameTaken(): void
  execute(params: unknown, call: HarnessToolCall): Promise<HarnessToolResult>
}

export type HarnessToolCall = {
  /** The same for as long as this call lasts, whatever happens to the connection. */
  toolCallId: string
  /** Aborted when the person stops the run. */
  signal: AbortSignal | undefined
  /** This tool's calls in earlier messages, oldest first. One that never ended has no `details`. */
  earlierCalls(): { toolCallId: string; params: unknown; details: unknown }[]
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
    listener: (event: PiHookEvents[Name]) => void
  ): void
  /** Runs each time Quirky connects and the module is on, a reload included, and when a person
   *  turns the module back on. */
  onConnected(listener: () => void | Promise<void>): void
  /** Runs when the module is turned off: drop what you hold, since you won't hear Pi until it is on
   *  again. Its status line is already cleared. */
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
  /** Gives the model a tool from the next run on, and takes it away while the module is off. Call it
   *  from `start`. A tool another extension adds later under the same name stays hidden until Pi
   *  starts without this one: Pi doesn't say that it was added. */
  offerTool(tool: HarnessTool): void
  /** A line in the chat's status strip; null clears it. Showing one sends Quirky no message. */
  showStatus(text: string | null): void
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
