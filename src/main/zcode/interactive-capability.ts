import { runProcess } from '@quirky/process-host'
import type { GlobalSettings } from '../../shared/global-settings-types'
import {
  resolveExecutableCommand,
  withCliRuntimeOnPath
} from '../../shared/node-cli-command-resolution'
import { structuredAgentCommandToken } from '../../shared/tui-agent-launch-command-override'
import {
  isZCodeMissingTuiOutput,
  type ZCodeInteractiveCapability
} from '../../shared/zcode-missing-tui'

/**
 * Asking a `zcode` build whether it can open a session, before Quirky opens a pane for it.
 *
 * Why a deliberate probe and not a rule over the pane's output: the failure lands within
 * about half a second of spawn, so anything watching a live stream races it. Asking the
 * question directly is race-free, answerable once, and can run before the user ever sees a
 * terminal.
 *
 * Why running it is the only way to ask: ZCode's `--version` and `doctor` are identical
 * between a build that has the TUI and one that does not (measured on both), because the
 * TUI is only ever touched on the `tui` command path — `runTuiCommand` calls
 * `loadTuiRuntime()` before anything else, and every other subcommand returns without it.
 *
 * That same ordering is what makes the answer unambiguous. With no TTY:
 *   - a build WITHOUT the TUI fails in `loadTuiRuntime` → Node's module-resolution error
 *   - a build WITH the TUI loads, then `runTui` rejects the missing TTY
 * so the module error is present exactly when the terminal UI is absent.
 *
 * All three shipping shapes land correctly: an npm/node-bundle install resolves
 * `@zcode/tui` as a real package (it is an esbuild external, never inlined); a SEA build
 * always carries the TUI as embedded assets; and the desktop app's bundled runtime carries
 * neither, which is the case worth catching.
 */
export type { ZCodeInteractiveCapability }

// Why bounded: the answer arrives in well under a second on both builds measured. A hang
// means something unexpected, and an unexpected build must not be called broken.
const PROBE_TIMEOUT_MS = 6_000

const cached = new Map<string, ZCodeInteractiveCapability>()
const inFlight = new Map<string, Promise<ZCodeInteractiveCapability>>()

type ResolveOptions = NonNullable<Parameters<typeof resolveExecutableCommand>[1]>

export function _resetZCodeInteractiveCapabilityForTests(): void {
  cached.clear()
  inFlight.clear()
}

function isDirectZCodeExecutable(program: string): boolean {
  return (program.split('/').pop() ?? '') === 'zcode'
}

// A launch wrapper or custom flags are the user's own command; an advisory probe must not run them.
function resolveZCodeProgram(
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined,
  options: ResolveOptions
): string | null {
  const override = settings?.agentCmdOverrides?.zcode?.trim()
  const token = override ? structuredAgentCommandToken(override) : 'zcode'
  if (!token || (override && !isDirectZCodeExecutable(token))) {
    return null
  }
  return resolveExecutableCommand(token, options)
}

async function probe(program: string): Promise<ZCodeInteractiveCapability> {
  try {
    const result = await runProcess({
      program,
      args: [],
      // A CLI found in a version-manager dir needs its sibling node, as chats give it.
      env: withCliRuntimeOnPath(program, process.env),
      // Why an explicit empty stdin: the child gets a pipe at EOF rather than a terminal, so
      // a build that HAS the TUI declines instead of taking the probe interactive.
      input: '',
      timeoutMs: PROBE_TIMEOUT_MS
    })
    if (result.timedOut) {
      return 'unknown'
    }
    return isZCodeMissingTuiOutput(`${result.stderr}\n${result.stdout}`)
      ? 'missing-tui'
      : 'interactive'
  } catch {
    // Why fail open: a spawn that never ran says nothing about the build. Reporting
    // 'missing-tui' here would accuse a perfectly good CLI on an unrelated failure.
    return 'unknown'
  }
}

/** Whether the `zcode` a pane would run can open a session. Definitive answers are cached per resolved command. */
export function readZCodeInteractiveCapability(
  settings?: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null,
  options: ResolveOptions = {}
): Promise<ZCodeInteractiveCapability> {
  const program = resolveZCodeProgram(settings, options)
  if (!program) {
    return Promise.resolve('unknown')
  }
  const verdict = cached.get(program)
  if (verdict !== undefined) {
    return Promise.resolve(verdict)
  }
  let pending = inFlight.get(program)
  if (!pending) {
    pending = probe(program).then((result) => {
      // Why only remember a definitive answer: 'unknown' is usually transient (a timeout, a
      // spawn refused under load), and caching it would suppress the notice for the session.
      if (result !== 'unknown') {
        cached.set(program, result)
      }
      inFlight.delete(program)
      return result
    })
    inFlight.set(program, pending)
  }
  return pending
}
