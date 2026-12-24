import { spawn } from 'node:child_process'

const TRANSCRIPT_LIMIT = 64 * 1024 * 1024

function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // already gone
  }
}

/**
 * Runs a command that prints one JSON record per line and exits. `finished` resolves with the exit
 * code, or null when it could not start or was killed.
 */
export function startJsonLineProcess(command, args, { cwd, environment, input, onRecord }) {
  const child = spawn(command, args, {
    cwd,
    env: environment,
    // Its own group, so that stopping it reaches the commands it runs
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const received = []
  let size = 0
  let rest = ''
  const receive = (line) => {
    let record
    try {
      record = JSON.parse(line)
    } catch {
      return
    }
    if (record !== null && typeof record === 'object') {
      onRecord(record)
    }
  }
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    size += chunk.length
    if (size > TRANSCRIPT_LIMIT) {
      killGroup(child)
      return
    }
    received.push(chunk)
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    lines.forEach(receive)
  })
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const finished = new Promise((resolve) => {
    child.once('error', () => resolve(null))
    child.once('close', (code) => {
      receive(rest)
      resolve(code)
    })
  })
  return {
    finished,
    transcript: () => received.join(''),
    async stop() {
      if (child.pid !== undefined) {
        killGroup(child)
        await finished
      }
    }
  }
}

const VERSION_TIME_LIMIT_MS = 10_000

/** The text a program prints for `--version`, or null when it does not answer. */
export function readVersionText(command, environment) {
  return new Promise((resolve) => {
    const child = spawn(command, ['--version'], {
      env: environment,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: VERSION_TIME_LIMIT_MS,
      killSignal: 'SIGKILL'
    })
    let text = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      text = (text + chunk).slice(0, 4096)
    })
    child.once('error', () => resolve(null))
    child.once('close', (code) => resolve(code === 0 ? text : null))
  })
}
