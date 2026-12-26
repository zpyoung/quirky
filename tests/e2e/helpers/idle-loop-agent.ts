import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'

export type FakeLoopAgent = {
  /** For `agentCmdOverrides.claude`. */
  command: string
  /** For `agentCmdOverrides.codex`, when the fake has a second CLI. */
  codexCommand?: string
  /** The host resolves `claude` from PATH before it applies the command override. */
  searchPath: string
  /** Holds the fake's files, which its scripts reach as `__dirname`. */
  directory: string
  remove: () => void
}

/** A stand-in for `claude` that accepts input and never finishes, so a loop stays in iteration 1. */
export function createIdleLoopAgent(): FakeLoopAgent {
  return createFakeLoopAgent(['process.stdin.resume()', 'setInterval(() => {}, 60_000)'].join('\n'))
}

/** Stand-ins for `claude`, and for `codex` when given, that each run a CommonJS script. */
export function createFakeLoopAgent(source: string, codexSource?: string): FakeLoopAgent {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'quirky-idle-loop-'))
  const install = (name: string, cli: string, script: string): string => {
    const agent = path.join(directory, name)
    writeFileSync(agent, `#!/usr/bin/env node\n${script}\n`)
    chmodSync(agent, 0o755)
    symlinkSync(agent, path.join(directory, cli))
    return buildFakeAgentCommandOverride(agent)
  }
  return {
    command: install('fake-loop-agent', 'claude', source),
    ...(codexSource === undefined
      ? {}
      : { codexCommand: install('fake-loop-codex', 'codex', codexSource) }),
    searchPath: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
    directory,
    remove: () => rmSync(directory, { recursive: true, force: true })
  }
}
