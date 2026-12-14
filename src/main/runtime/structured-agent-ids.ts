/**
 * The agent ids this build registers a structured chat for, as literals so persistence can read
 * them without importing every agent runtime. `structured-agent-runtime-metadata.test.ts` pins
 * this list to the runtime catalog, in order.
 */
export const STRUCTURED_AGENT_IDS: readonly string[] = [
  'pi',
  'codex',
  'claude',
  'grok',
  'opencode',
  'opencode2',
  'omp',
  'antigravity',
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'mercury-supervisor'
]
