// What an agent extension uses to talk to the Quirky that runs the chat. Quirky holds everything
// that must last: the switches, the stored reports and the commands nobody has answered.

export type RunTotals = { runs: number; toolCalls: number; toolFailures: number }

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

/** The modules Quirky knows and what each one may say. A new module gets an entry here. */
export type HarnessModuleMessages = {
  'run-summary': {
    requests: { totals: { params: Record<string, never>; result: RunTotals } }
    events: { 'run-finished': { toolCalls: number; toolFailures: number; durationMs: number } }
    commands: { 'show-totals': { params: RunTotals; result: { shown: boolean } } }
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
}

/** The Pi events a module may listen to, with the fields it may rely on. */
export type PiHookEvents = {
  before_agent_start: object
  agent_start: object
  agent_settled: object
  session_tree: object
  tool_execution_end: { toolCallId: string; toolName: string; isError: boolean }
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

/** `code` is what Quirky answered, such as `module-off`, `expired` or `disconnected`. */
export declare class HarnessBridgeError extends Error {
  constructor(code: string, message?: string)
  readonly code: string
}

export type HarnessModuleBridge<Id extends keyof HarnessModuleMessages> = {
  /** Listens to Pi while the module is on. A listener that throws never reaches Pi. */
  on<Name extends keyof PiHookEvents>(
    name: Name,
    listener: (event: PiHookEvents[Name]) => void | Promise<void>
  ): void
  /** Resolves when Quirky has first answered and the modules are set up, or after three seconds. */
  ready(): Promise<void>
  /** Runs each time Quirky connects and the module is on, a reload included, and when a person
   *  turns the module back on. Pi waits up to three seconds for a promise a listener returns, here
   *  and in `on`, so what it sets up is there for the next message. */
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
  /** A line in the chat's status strip; null clears it. Showing one sends Quirky no message. */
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
