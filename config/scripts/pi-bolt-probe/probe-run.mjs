import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startPiBoltRpc } from './pi-bolt-rpc.mjs'
import { redactText } from './probe-results.mjs'
import { startStandin } from './standin-model.mjs'

export const TIME_LIMITS_MS = { local: 30_000, claude: 180_000 }
export const EXTENSION_PATH = path.join(import.meta.dirname, 'probe-extension.mjs')
export const STANDIN_MODEL_ID = 'standin-1'

// an allowlist, so that no provider key can reach a local check
const LOCAL_ENV_NAMES = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL']
const OUTCOME_STATUSES = ['works', 'does-not-work', 'unsupported', 'skipped', 'could-not-check']
const VERSION_TIME_LIMIT_MS = 10_000
const VERSION_OUTPUT_LIMIT = 8000

/** Thrown by a check that could not reach a verdict. `reason` is saved, so it must be safe to commit. */
export class CouldNotCheckError extends Error {
  constructor(reason) {
    super(reason)
    this.name = 'CouldNotCheckError'
    this.reason = reason
  }
}

export function parseVersions(text) {
  const found =
    /Pi-Bolt (\d+\.\d+\.\d+[\w.+-]*), Pi (\d+\.\d+\.\d+[\w.+-]*)(?:, ([a-z0-9]+(?:-[a-z0-9]+)+))?/.exec(
      text
    )
  return found
    ? {
        piBoltVersion: found[1],
        piVersion: found[2],
        platform: found[3] ?? `${process.platform}-${process.arch}`
      }
    : null
}

/** The versions and platform reported by `command --version`, or null when they cannot be read. */
export async function readVersions(command) {
  return new Promise((resolve) => {
    // its own process group, so that the time limit also reaches anything it started
    const child = spawn(command, ['--version'], {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const output = ['', '']
    for (const [index, stream] of [child.stdout, child.stderr].entries()) {
      stream?.setEncoding('utf8').on('data', (chunk) => {
        output[index] = (output[index] + chunk).slice(0, VERSION_OUTPUT_LIMIT)
      })
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        // already gone
      }
      // a process that left the group could otherwise hold the pipes open
      child.stdout.destroy()
      child.stderr.destroy()
    }, VERSION_TIME_LIMIT_MS)
    child.once('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? parseVersions(output.join('\n')) : null)
    })
    // spawn throws rather than emits for some failures, such as a file that is not a program
  }).catch(() => null)
}

/** The entries the test extension has logged so far. */
export function readProbeLog(file) {
  if (!existsSync(file)) {
    return []
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function createWorkspace() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'pi-bolt-probe-')))
  const workspace = {
    root,
    projectDir: path.join(root, 'project'),
    sessionDir: path.join(root, 'sessions'),
    agentDir: path.join(root, 'agent'),
    logFile: path.join(root, 'probe-log.jsonl'),
    configFile: path.join(root, 'probe-config.json')
  }
  for (const directory of [workspace.projectDir, workspace.sessionDir, workspace.agentDir]) {
    mkdirSync(directory)
  }
  return workspace
}

function standinModels(url) {
  const model = {
    id: STANDIN_MODEL_ID,
    name: 'Stand-in',
    contextWindow: 200_000,
    maxTokens: 8192
  }
  return {
    providers: {
      standin: { baseUrl: url, apiKey: 'standin', api: 'anthropic-messages', models: [model] }
    }
  }
}

function localEnvironment(agentDir) {
  const inherited = LOCAL_ENV_NAMES.filter((name) => process.env[name] !== undefined).map(
    (name) => [name, process.env[name]]
  )
  return { ...Object.fromEntries(inherited), PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1' }
}

function createCheckContext(command, check, buildFaults) {
  const workspace = createWorkspace()
  const clients = []
  const standins = []
  let closed = false

  function assertOpen() {
    if (closed) {
      throw new Error('this check has already ended')
    }
  }

  const context = {
    command,
    workspace,
    async startStandin(script) {
      assertOpen()
      const standin = await startStandin(script)
      if (closed) {
        await standin.stop()
        assertOpen()
      }
      standins.push(standin)
      return standin
    },
    async startPiBolt({
      model = check.model === 'claude' ? 'claude' : 'stand-in',
      standin,
      config = {},
      args = [],
      env = {},
      settings,
      extensionPath = EXTENSION_PATH
    } = {}) {
      assertOpen()
      const local = model !== 'claude'
      if (local) {
        if (!standin) {
          throw new Error('a local check needs a stand-in')
        }
        writeFileSync(
          path.join(workspace.agentDir, 'models.json'),
          JSON.stringify(standinModels(standin.url))
        )
        if (settings) {
          writeFileSync(path.join(workspace.agentDir, 'settings.json'), JSON.stringify(settings))
        }
      }
      writeFileSync(workspace.configFile, JSON.stringify({ ...config, ...buildFaults }))
      const client = startPiBoltRpc({
        command,
        cwd: workspace.projectDir,
        env: {
          ...(local ? localEnvironment(workspace.agentDir) : process.env),
          ...env,
          PROBE_CONFIG: workspace.configFile,
          PROBE_LOG: workspace.logFile
        },
        extensionPath,
        sessionDir: workspace.sessionDir,
        args: local ? ['--provider', 'standin', '--model', STANDIN_MODEL_ID, ...args] : args
      })
      clients.push(client)
      await client.request({ type: 'get_state' })
      return client
    }
  }

  async function close() {
    closed = true
    // pi-bolt first, so it never sees its stand-in disappear and retries
    await Promise.allSettled(clients.map((client) => client.stop()))
    await Promise.allSettled(standins.map((standin) => standin.stop()))
    try {
      rmSync(workspace.root, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      console.warn('pi-bolt probe: a temporary folder could not be removed')
    }
  }

  return { context, close }
}

function timedOutOutcome(isClaude, limitMs) {
  const limit = `${limitMs / 1000} seconds`
  return isClaude
    ? { status: 'could-not-check', reason: `no result within ${limit}` }
    : {
        status: 'does-not-work',
        expected: `the check finishes within ${limit}`,
        actual: 'it was still running'
      }
}

function errorOutcome(error) {
  if (error instanceof CouldNotCheckError) {
    return { status: 'could-not-check', reason: error.reason }
  }
  const [firstLine] = String(error?.message ?? error).split('\n')
  return {
    status: 'does-not-work',
    expected: 'the check runs without an error',
    actual: redactText(firstLine).slice(0, 300)
  }
}

async function runCheck(check, { command, timeLimits, signal, buildFaults }) {
  const { context, close } = createCheckContext(command, check, buildFaults)
  const isClaude = check.model === 'claude'
  const limitMs = timeLimits[isClaude ? 'claude' : 'local']
  let timer
  let interrupt
  try {
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => resolve(timedOutOutcome(isClaude, limitMs)), limitMs)
    })
    const interrupted = new Promise((resolve) => {
      interrupt = resolve
      signal?.addEventListener('abort', interrupt)
    })
    const outcome = await Promise.race([
      Promise.resolve().then(() => check.run(context)),
      expired,
      interrupted
    ])
    return OUTCOME_STATUSES.includes(outcome?.status)
      ? outcome
      : errorOutcome(new Error('the check reported no outcome'))
  } catch (error) {
    return errorOutcome(error)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', interrupt)
    await close()
  }
}

/**
 * Runs checks one at a time and returns a result for each, in the order given.
 *
 * A check is `{ id, title, model: 'none' | 'stand-in' | 'claude', run(context) }`, where `run`
 * resolves to `{ status: 'works' }`, `{ status: 'does-not-work', expected, actual }`, or a
 * `{ status, reason }` whose status is `unsupported`, `skipped` or `could-not-check`.
 *
 * `context` is `{ command, workspace, startStandin(script), startPiBolt(options) }`. `workspace`
 * holds the paths `root`, `projectDir` (pi-bolt's cwd), `sessionDir`, `agentDir`, `logFile` and
 * `configFile`. `startPiBolt` resolves with the client of `startPiBoltRpc` once it answers, and
 * takes `{ standin, config, args, env, model, settings, extensionPath }`: `standin` is required
 * unless the model is Claude, `config` is what the extension reads, `args` are extra flags, `env`
 * overrides variables (undefined removes one), `settings` is a local check's Pi settings file, and a
 * null `extensionPath` starts Pi without the test extension.
 *
 * Everything started through `context` is stopped and the workspace removed when the check ends.
 * Aborting `signal` ends the current check the same way, then rejects with the abort reason.
 *
 * `buildFaults` makes every check see a lesser build: `absentHooks` are neither run nor
 * documented, and an error in one of `fatalHooks` ends pi-bolt.
 */
export async function runChecks(
  checks,
  { command, timeLimits = TIME_LIMITS_MS, signal, buildFaults }
) {
  const results = []
  for (const check of checks) {
    signal?.throwIfAborted()
    const { id, title, model } = check
    results.push({
      id,
      title,
      model,
      ...(await runCheck(check, { command, timeLimits, signal, buildFaults }))
    })
  }
  signal?.throwIfAborted()
  return results
}
