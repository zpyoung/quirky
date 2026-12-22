import { appendFileSync, readFileSync } from 'node:fs'
import { registerClaudeHooks } from './claude-hooks.mjs'
import { registerLocalHooks } from './local-hooks.mjs'

const probe = {
  /** What the running check asked the extension to do. */
  readConfig: () => JSON.parse(readFileSync(process.env.PROBE_CONFIG, 'utf8')),
  log: (entry) => appendFileSync(process.env.PROBE_LOG, `${JSON.stringify(entry)}\n`)
}

/** The probe's test extension: records that it loaded, then adds each check group's hooks. */
export default function probeExtension(pi) {
  probe.log({ type: 'loaded', source: import.meta.filename })
  registerLocalHooks(pi, probe)
  registerClaudeHooks(pi, probe)
}
