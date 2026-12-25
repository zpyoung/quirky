import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'

export type FakeLoopAgent = {
  /** For `agentCmdOverrides.claude`. */
  command: string
  /** The host resolves `claude` from PATH before it applies the command override. */
  searchPath: string
  remove: () => void
}

/** A stand-in for `claude` that accepts input and never finishes, so a loop stays in iteration 1. */
export function createIdleLoopAgent(): FakeLoopAgent {
  return createFakeLoopAgent(['process.stdin.resume()', 'setInterval(() => {}, 60_000)'].join('\n'))
}

/** A stand-in for `claude` that runs `source` as a CommonJS script. */
export function createFakeLoopAgent(source: string): FakeLoopAgent {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'quirky-idle-loop-'))
  const agent = path.join(directory, 'fake-loop-agent')
  writeFileSync(agent, `#!/usr/bin/env node\n${source}\n`)
  chmodSync(agent, 0o755)
  symlinkSync(agent, path.join(directory, 'claude'))
  return {
    command: buildFakeAgentCommandOverride(agent),
    searchPath: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
    remove: () => rmSync(directory, { recursive: true, force: true })
  }
}
