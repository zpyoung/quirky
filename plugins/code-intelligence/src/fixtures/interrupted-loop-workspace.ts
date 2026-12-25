const FOLDER = 'src/main/fork-loops'
const LOOP_DRIVER = `${FOLDER}/loop-driver.ts`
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

/** A channel that leads into the same two functions, for the panel, where a path starts at one. */
export const LOOP_RETRY = {
  'src/main/ipc/loops.ts': `import { ipcMain } from 'electron'
import { relaunchLoopAgent } from '../fork-loops/loop-agent-session'
import { deliverIterationPrompt } from '../fork-loops/loop-iteration-prompt'

ipcMain.handle('loops:retry', async (_event, runtime) => {
  await relaunchLoopAgent(runtime)
  await deliverIterationPrompt(runtime)
})
`
}
