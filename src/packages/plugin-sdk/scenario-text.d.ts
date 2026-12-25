export type Scenario = {
  /** `SC-2`, or `scenario:<16 hex>` when the text gives no ID or uses one ID twice. */
  id: string
  title: string
  given: string
  when: string
  /** The Then step. A `then` property would make the scenario look like a promise. */
  outcome: string
  /** Sentences of `outcome` that prohibit something. It can miss one, so show `outcome` as well. */
  mustNot: string[]
  /** False when Given, When or Then is missing; that field is empty. */
  complete: boolean
  /** Lines counted from 1 in the text that was read. */
  range: { startLine: number; endLine: number }
}

export declare function scenariosIn(text: string): Scenario[]

/** Reads texts that belong together, so an ID that two of them use names neither scenario. */
export declare function scenariosAcross(texts: readonly string[]): Scenario[][]

/** What each line is by the rules that find scenarios. Lines of a code block are `text` or `blank`. */
export declare function lineKindsIn(text: string): ('blank' | 'break' | 'heading' | 'text')[]
