import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { registerClaudeHooks } from './claude-hooks.mjs'
import { registerExtensionToolCommand } from './extension-tool-check.mjs'
import { registerLifecycleHooks } from './lifecycle-hooks.mjs'
import { registerLocalHooks } from './local-hooks.mjs'
import { registerToolSelection } from './tool-selection-hooks.mjs'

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

/** Pi as a build without `absentHooks` would offer it: they are neither run nor documented. */
function withoutHooks(pi, absentHooks) {
  return {
    on: (name, handler) => (absentHooks.includes(name) ? undefined : pi.on(name, handler)),
    registerCommand: (name, command) => pi.registerCommand(name, command),
    registerTool: (tool) => pi.registerTool(tool),
    getActiveTools: () => pi.getActiveTools(),
    getAllTools: () => pi.getAllTools(),
    setActiveTools: (names) => pi.setActiveTools(names)
  }
}

/** The probe's test extension: records that it loaded, then adds each check group's hooks. */
export default function probeExtension(realPi) {
  const { absentHooks = [] } = probe.readConfig()
  const pi = withoutHooks(realPi, absentHooks)
  probe.log({
    type: 'loaded',
    source: import.meta.filename,
    documentedNames: documentedNames()?.filter((name) => !absentHooks.includes(name)) ?? null
  })
  // first, so that a hook is recorded before another handler can block or throw
  registerLifecycleHooks(pi, probe)
  registerLocalHooks(pi, probe)
  registerClaudeHooks(pi, probe)
  registerToolSelection(pi, probe)
  registerExtensionToolCommand(pi, probe)
}
