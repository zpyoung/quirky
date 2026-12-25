import { claudeCodeArm } from './claude-code-arm.mjs'
import { codexArm } from './codex-arm.mjs'
import { piBoltArm } from './pi-bolt-arm.mjs'
import { scriptedPiBoltArm } from './scripted-pi-bolt-arm.mjs'

const ADAPTERS = new Map(
  [piBoltArm, claudeCodeArm, codexArm, scriptedPiBoltArm].map((adapter) => [
    adapter.harness,
    adapter
  ])
)
/** Stock Pi-Bolt, or the scripted arm that stands in for it. */
const CONTROL_HARNESSES = new Set([piBoltArm.harness, scriptedPiBoltArm.harness])
/** Harnesses that are compared later. Until they have an adapter, their attempts are unavailable. */
const PLANNED_HARNESSES = new Set(['pi-durable'])

const DEFAULT_COMPARATORS = [claudeCodeArm.harness, codexArm.harness]

/** Reads `<arm id>=<harness>` with an optional `:<model>@<effort>`. */
export function parseArm(text) {
  const found = /^([\w.-]+)=([\w.-]+)(?::(.+)@([\w.-]+))?$/.exec(text)
  if (!found) {
    throw new Error(`"${text}" is not <arm id>=<harness>:<model>@<effort>`)
  }
  const [, armId, harness, model, effort] = found
  if (!ADAPTERS.has(harness) && !PLANNED_HARNESSES.has(harness)) {
    throw new Error(`"${harness}" is not a known harness`)
  }
  return { armId, harness, selection: model ? { model, effort } : null }
}

export function defaultArms({ standin }) {
  const control = standin ? scriptedPiBoltArm.harness : piBoltArm.harness
  return [control, ...DEFAULT_COMPARATORS].map((harness) => parseArm(`${harness}=${harness}`))
}

export const adapterFor = (harness) => ADAPTERS.get(harness) ?? null

export const roleOf = (harness) => (CONTROL_HARNESSES.has(harness) ? 'control' : 'comparator')
