import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { registerClaudeHooks } from './claude-hooks.mjs'
import { registerLifecycleHooks } from './lifecycle-hooks.mjs'
import { registerLocalHooks } from './local-hooks.mjs'

const probe = {
  /** What the running check asked the extension to do. */
  readConfig: () => JSON.parse(readFileSync(process.env.PROBE_CONFIG, 'utf8')),
  log: (entry) => appendFileSync(process.env.PROBE_LOG, `${JSON.stringify(entry)}\n`)
}

/** Every name shaped like a hook in this build's own guide, or null when it ships none. */
function documentedNames() {
  const guide = path.join(path.dirname(process.execPath), 'docs', 'extensions.md')
  try {
    return [...new Set(readFileSync(guide, 'utf8').match(/\b[a-z]+(?:_[a-z]+)+\b/g))]
  } catch {
    return null
  }
}

/** The probe's test extension: records that it loaded, then adds each check group's hooks. */
export default function probeExtension(pi) {
  probe.log({ type: 'loaded', source: import.meta.filename, documentedNames: documentedNames() })
  registerLocalHooks(pi, probe)
  registerClaudeHooks(pi, probe)
  registerLifecycleHooks(pi, probe)
}
