// What an agent extension uses to talk to the Quirky that runs the chat. Quirky holds everything
// that must last: the switches, the stored reports and the commands nobody has answered.

import type { CheckExpectation, CheckResult, VerificationChecklist } from './check-results.js'

export type RunTotals = { runs: number; toolCalls: number; toolFailures: number }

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
}

/** The Pi events a module may listen to, with the fields it may rely on. */
export type PiHookEvents = {
  agent_start: object
  agent_settled: object
  tool_execution_start: { toolCallId: string; toolName: string; args: unknown }
  tool_execution_end: { toolCallId: string; toolName: string; isError: boolean }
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
    options?: { timeoutMs?: number }
  ): Promise<HarnessModuleMessages[Id]['requests'][Name] extends { result: infer R } ? R : never>
  /** Reports a fact for Quirky to store. It is sent again until Quirky says it is stored; one that
   *  waits too long, or is refused, shows in the chat's status strip. */
  report<Name extends keyof HarnessModuleMessages[Id]['events']>(
    name: Name,
    payload: HarnessModuleMessages[Id]['events'][Name]
  ): void
  /** A line in the chat's status strip; null clears it. Showing one sends Quirky no message, and
   *  does nothing while the module is off. */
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
