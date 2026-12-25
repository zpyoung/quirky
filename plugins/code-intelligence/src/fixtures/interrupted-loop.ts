import { readFileSync } from 'node:fs'

const FOLDER = 'src/main/fork-loops'
export const LOOP_DRIVER = `${FOLDER}/loop-driver.ts`
export const LOOP_SESSION = `${FOLDER}/loop-agent-session.ts`
export const LOOP_RELAUNCH = `${FOLDER}/agent-session-relaunch.ts`

/** One iteration of a Loop, in the files and functions that the step manifest names. */
export const LOOP_WORKSPACE = {
  [LOOP_DRIVER]: `import { relaunchLoopAgent } from './loop-agent-session'
import { deliverIterationPrompt } from './loop-iteration-prompt'

export class LoopDriver {
  constructor(private readonly runtime) {}

  async run() {
    await this.runIteration(false)
    await this.runIteration(true)
  }

  private async runIteration(isRetry: boolean) {
    if (isRetry) {
      await relaunchLoopAgent(this.runtime)
    }
    await deliverIterationPrompt(this.runtime)
  }
}
`,
  [`${FOLDER}/loop-iteration-prompt.ts`]: `import { sendAgentPrompt } from './loop-agent-session'

export async function deliverIterationPrompt(runtime) {
  await sendAgentPrompt(runtime)
}
`,
  [LOOP_SESSION]: `import { relaunchAgentInNewTab } from './agent-session-relaunch'

export async function relaunchLoopAgent(runtime) {
  await relaunchAgentInNewTab(runtime)
}

export async function sendAgentPrompt(runtime) {
  await runtime.sendTerminalAgentPrompt('tidy')
}
`,
  [LOOP_RELAUNCH]: `export async function relaunchAgentInNewTab(runtime) {
  return runtime.launchAgentTerminal('claude')
}
`
}

export const LOOP_START = { path: LOOP_DRIVER, symbol: 'LoopDriver.runIteration' }

const read = (file: string): string =>
  readFileSync(new URL(`./interrupted-loop/${file}.json`, import.meta.url), 'utf8')

export const LOOP_STEPS = read('steps')

/** What `tests/e2e/recovery` recorded of a send that fails before or after the prompt was written. */
export const LOOP_RUNS = {
  recovered: { run: 'loop-send-before-writing', text: read('recovered') },
  failed: { run: 'loop-send-after-writing', text: read('failed') }
}

export const loopBinding = (workspaceId: string, run: string) => ({
  workspaceId,
  source: 'loop-recovery',
  environment: 'ci',
  run,
  build: { kind: 'commit', digest: 'a'.repeat(40) }
})
