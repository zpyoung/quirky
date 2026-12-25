import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { buildFakeAgentCommandOverride } from './fake-agent-command-override'
import type { ClaudeStub } from './structured-claude-stub'

const launch = z.object({ args: z.array(z.string()) })

/** Turns the stub into a Claude that stays open in a terminal and records what it is given. */
export async function installTerminalClaudeStub(stub: ClaudeStub) {
  const script = join(dirname(stub.launchLog), 'terminal-agent.cjs')
  const inputLog = `${stub.launchLog}.input`
  const startLog = `${stub.launchLog}.agents`
  await writeFile(
    script,
    `
    const { appendFileSync } = require('node:fs')
    const args = process.argv.slice(2)
    appendFileSync(${JSON.stringify(stub.launchLog)}, JSON.stringify({ args }) + '\\n')
    if (args.includes('--version')) {
      console.log('2.1.310 (Claude Code)')
      process.exit(0)
    }
    if (!args.includes('-p') && !args.includes('--print')) {
      appendFileSync(${JSON.stringify(startLog)}, JSON.stringify({ args }) + '\\n')
    }
    process.title = 'claude'
    process.stdin.setRawMode?.(true)
    process.stdin.on('data', (data) => {
      appendFileSync(${JSON.stringify(inputLog)}, data)
      process.stdout.write('\\x1b[?25h')
    })
    process.stdin.resume()
    process.stdout.write('\\x1b]0;Claude Code ready\\x07\\x1b[?2004h\\x1b[?2031h\\x1b[2J\\x1b[HClaude Code\\r\\n❯\\u00a0\\x1b[?25h')
  `
  )
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
  await writeFile(
    stub.command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`
  )
  const lines = async (file: string) =>
    (await readFile(file, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => launch.parse(JSON.parse(line)))
  return {
    /** The value for `agentCmdOverrides.claude`. */
    command: buildFakeAgentCommandOverride(stub.command),
    /** Everything any agent was handed, as arguments or typed input, with plain newlines. */
    async received() {
      const args = (await lines(stub.launchLog)).flatMap((entry) => entry.args)
      const input = await readFile(inputLog, 'utf8').catch(() => '')
      return `${args.join('\n')}\n${input}`.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    },
    /** How many agents have started; version probes and one-shot prints are not agents. */
    agentStarts: async () => (await lines(startLog)).length
  }
}
