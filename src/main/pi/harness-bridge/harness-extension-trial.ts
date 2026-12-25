import { runProcess } from '@quirky/process-host'
import type { DeclaredProgramStart } from '../../runtime/structured-agent-declared-launch-check'

const TRIAL_TIMEOUT_MS = 10_000

/** What has already loaded in this app run, by program, its version and the copy's path. */
const loaded = new Set<string>()

/** Whether Pi starts with the extension. One it can't load makes it exit at once, which would end
 *  the chat, so the first start tries it alone: no session file, and none of the user's
 *  extensions. */
export function trialLoadHarnessExtension(launch: {
  command: string
  cwd: string
  env: Record<string, string>
  versionOutput: string
  /** The approval gate every start of a plugin's program goes through. */
  start?: DeclaredProgramStart
}): (path: string, mayLoad: () => boolean) => Promise<boolean> {
  return async (path, mayLoad) => {
    const { command, cwd, env, versionOutput, start } = launch
    const key = JSON.stringify([command, versionOutput, path])
    if (loaded.has(key)) {
      return true
    }
    const run = async () =>
      mayLoad()
        ? runProcess({
            program: command,
            args: ['--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills', '-e', path],
            cwd,
            env,
            input: '',
            timeoutMs: TRIAL_TIMEOUT_MS,
            maxOutputBytes: 64 * 1024
          })
        : null
    const tried = start ? await start(command, run) : await run()
    if (!tried || tried.timedOut || tried.code !== 0) {
      if (tried) {
        console.warn('[harness-extension] Pi could not load it:', tried.stderr.slice(0, 500))
      }
      return false
    }
    loaded.add(key)
    return true
  }
}
