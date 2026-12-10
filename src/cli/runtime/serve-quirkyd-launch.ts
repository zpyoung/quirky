/**
 * `quirky serve` on this machine's quirkyd slot. Whether to (and the slot itself) is decided
 * app-side by `src/main/quirkyd/quirkyd-local-serve-selection.ts`; the CLI only asks and runs.
 */
import { basename, dirname, join } from 'node:path'
import { readFileSync, realpathSync } from 'node:fs'
import {
  QUIRKYD_CLI_ENTRY_FILENAME,
  QUIRKYD_STANDALONE_FILENAME,
  QUIRKYD_VERSION_FILENAME
} from '../../shared/quirkyd-artifacts'
import { runProcess, spawnProcess } from '@quirky/process-host'
import type { ProcessSpec } from '@quirky/process-host/process-spec'
import {
  QUIRKYD_LOCAL_SERVE_SELECTION_ENTRY,
  QUIRKYD_LOCAL_SERVE_SELECTION_FLAGS as FLAGS,
  SERVE_RUNTIME_ENV,
  parseServeRuntimeSelection,
  type ServeRuntimeSelection
} from '../../shared/quirkyd-local-serve-selection'
import { waitForRecipeJson } from './serve-recipe-json'
import { superviseForegroundServe } from './serve-update-supervisor'
import { isSupervisedSpawnHeld } from './serve-supervised-stop'
import { redactingSpawn, shouldRedactSupervisedStdout } from './serve-pairing-redaction'
import { quirkydServeArgs, type ServeQuirkyAppArgs } from '../../shared/quirkyd-serve-argv'
import { SPEECH_RECOGNIZER_DIR_ENV } from '../../shared/speech/native-recognizer/speech-recognizer-package'
import { QUIRKY_SERVE_SUPERVISED_ENV } from '../../shared/serve-supervised-terminal-durability'

/** A first run may download and verify the pinned Node; bound it well past that. */
const SELECTION_TIMEOUT_MS = 10 * 60_000

/** Asks the app's own entry, run on the app's executable as plain Node, which host to serve on. */
export async function resolveLocalServeRuntime(
  options: {
    executable: string
    appRoot: string
    userDataPath: string
    usesMacUpdateHandoff: boolean
    env?: NodeJS.ProcessEnv
  },
  run: typeof runProcess = runProcess
): Promise<ServeRuntimeSelection> {
  // Why: only packaged macOS serve can take a remote app update, through Electron's updater and
  // this CLI's supervisor; quirkyd has no updater, so switching would drop that. An explicit
  // QUIRKY_SERVE_RUNTIME=quirkyd opts out, e.g. over SSH with no desktop login where Electron cannot start.
  if (
    options.usesMacUpdateHandoff &&
    (options.env ?? process.env)[SERVE_RUNTIME_ENV] !== 'quirkyd'
  ) {
    return {
      kind: 'electron',
      reason:
        'packaged macOS serve stays on Electron so paired clients can still update it (quirkyd has no app updater)'
    }
  }
  const entry = join(options.appRoot, 'out', 'main', `${QUIRKYD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
  try {
    const result = await run({
      program: options.executable,
      args: [entry, FLAGS.userData, options.userDataPath, FLAGS.appRoot, options.appRoot],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      // Why inherit stderr: a first run may download the pinned Node, and that progress is the
      // only sign `quirky serve` is not hung.
      stdio: ['ignore', 'pipe', 'inherit'],
      timeoutMs: SELECTION_TIMEOUT_MS
    })
    return (
      parseServeRuntimeSelection(result.stdout) ?? {
        kind: 'electron',
        reason: `the app did not answer which serve host to use (exit ${String(result.code)})`
      }
    )
  } catch (error) {
    return {
      kind: 'electron',
      reason: `the app could not check quirkyd: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/** The archive's CLI runs as a disk script inside the same executable that serves the runtime. */
export function resolveStandaloneServeRuntime(): Extract<
  ServeRuntimeSelection,
  { kind: 'quirkyd' }
> | null {
  if (!process.versions.bun || !process.argv[1]) {
    return null
  }
  const runtime = realpathSync(process.execPath)
  if (basename(runtime) !== QUIRKYD_STANDALONE_FILENAME) {
    return null
  }
  const root = dirname(runtime)
  if (realpathSync(process.argv[1]) !== join(root, QUIRKYD_CLI_ENTRY_FILENAME)) {
    return null
  }
  const version = readFileSync(join(root, QUIRKYD_VERSION_FILENAME), 'utf8').trim()
  return { kind: 'quirkyd', runtime, entry: '', version }
}

/** Electron serve binds every interface (`exposeNetworkByDefault`); quirkyd does it on request. */
export function serveWithQuirkyd(
  selection: Extract<ServeRuntimeSelection, { kind: 'quirkyd' }>,
  args: ServeQuirkyAppArgs,
  userDataPath: string | undefined,
  /** The caller's environment without `ELECTRON_RUN_AS_NODE`. */
  baseEnv: NodeJS.ProcessEnv,
  /** The app's browser client; the slot does not carry one, so quirkyd serves it from here. */
  webClientRoot?: string,
  /** The app's speech recognizer; the slot does not carry one either. */
  speechRecognizerDir?: string
): Promise<number> {
  const { BUN_BE_BUN: _bunInterpreterMode, ...standaloneEnv } = baseEnv
  const spec: ProcessSpec = {
    program: selection.runtime,
    args: [
      ...(selection.entry ? [selection.entry] : []),
      ...quirkydServeArgs(args, webClientRoot, selection.entry ? undefined : null)
    ],
    detached: args.recipeJson === true,
    cwd: dirname(selection.entry || selection.runtime),
    stdio: args.recipeJson === true ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: {
      ...(selection.entry ? baseEnv : standaloneEnv),
      ...(userDataPath ? { QUIRKY_USER_DATA: userDataPath } : {}),
      QUIRKY_VERSION: selection.version,
      // Always set: a value inherited from an Quirky terminal would name another install's copy.
      [SPEECH_RECOGNIZER_DIR_ENV]: speechRecognizerDir ?? '',
      // A service manager restarts this server, so it must not run terminals that die with it.
      [QUIRKY_SERVE_SUPERVISED_ENV]: args.supervise === true ? '1' : ''
    }
  }
  const spawnChild = shouldRedactSupervisedStdout(args.supervise === true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  if (isSupervisedSpawnHeld()) {
    return Promise.resolve(0)
  }
  const child = spawnChild(spec)
  if (args.recipeJson) {
    return waitForRecipeJson(child)
  }
  return superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
}
