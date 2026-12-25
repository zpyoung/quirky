/**
 * What every harness adapter provides. FAB-144 adds an arm by adding one of these to
 * `arm-registry.mjs`.
 *
 * @typedef {object} HarnessAdapter
 * @property {string} harness Its stable name in records.
 * @property {number} adapterVersion Raise it when a change here could change results.
 * @property {'live' | 'synthetic'} evidence `synthetic` arms never count as agent quality.
 * @property {string} program The command to look for when no `--binary` names one.
 * @property {string[]} [traceFolders]
 *   Where it keeps conversations inside its sign-in folder. Each attempt's are removed after it.
 * @property {string[]} [homeFolders]
 *   Folders of the home folder that it cannot sign in without. The rest is out of a worker's reach.
 * @property {(binary: string, environment: object) => Promise<{ harnessVersion: string, engineVersion: string | null } | null>} readVersion
 * @property {(options: { tools: string[] }) => object} describe
 *   `{ extensionSet, tools, settings, costSource }`, which go into the configuration digest.
 * @property {(context: SessionContext) => { environment: object, args: string[] }} plan
 *   What the worker would be started with. The runner checks it for hidden checks before starting.
 * @property {(context: SessionContext) => Promise<HarnessSession>} open
 *
 * @typedef {object} SessionContext
 * @property {string} command The program, already confined.
 * @property {string} workspace The worker's working folder.
 * @property {string} folder The attempt's own folder, for sessions and settings.
 * @property {{ model: string, effort: string }} selection
 * @property {string | null} signInFolder The harness's own folder that holds nothing but a sign-in.
 * @property {string[]} tools
 * @property {object} environment
 * @property {number} maxCostUsd
 * @property {Prices | null} prices What the person said a million tokens cost, in dollars.
 * @property {{ taskId: string, repetition: number, edits: object }} [script]
 *   A task's reference edits. Only synthetic arms get them.
 *
 * @typedef {{ input: number, cachedInput: number, output: number }} Prices
 *
 * @typedef {object} HarnessSession
 * @property {(prompt: string) => Promise<{ failure: string | null }>} turn
 * @property {() => { cost: object, usage: object | null, modelsServed: string[], humanRequests: number }} totals
 *   Also right after `turn` was cut short, where the cost is marked `partial`.
 * @property {() => string} transcript Only searched for hidden checks, and never saved.
 * @property {() => Promise<void>} stop Ends the harness and everything it started.
 */

export const NO_COST = { currency: null, micros: null, quality: 'unavailable' }

export const usdCost = (dollars, quality) => ({
  currency: 'USD',
  micros: String(Math.round(dollars * 1_000_000)),
  quality
})

/** The tool names a harness uses for the corpus's own tool names. */
export const toolNames = (names, allowed) => allowed.flatMap((tool) => names[tool] ?? [])
