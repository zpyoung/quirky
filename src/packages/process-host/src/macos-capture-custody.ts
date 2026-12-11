import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from './process-spec'
import { waitForPosixProcessGroupQuiescence } from './process-tree-termination'

const STOP_GRACE_MS = 2_000
const FORCE_SIGNAL = 'SIGUSR2'

// The guardian stays in the target's group. Only it signals the whole group, so a recycled
// numeric group id can never redirect a kill. Its IPC pipe belongs to the capture owner.
const GUARDIAN = String.raw`
const { execFile, spawn } = require('node:child_process')
const group = process.pid
let stopping = false
let finished = false
let hold

function signalOwnedGroup(signal) {
  process.kill(0, signal)
}

function stop() {
  if (finished || stopping) return
  stopping = true
  signalOwnedGroup('SIGTERM')
  hold = setTimeout(() => signalOwnedGroup('SIGKILL'), ${STOP_GRACE_MS})
}

function groupIsQuiet() {
  return new Promise((resolve) => {
    try {
      const probe = execFile('/bin/ps', ['-axo', 'pid=,pgid=,state='], {
        timeout: 1000,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024
      }, (error, output) => {
        resolve(!error && !output.split('\n').some((line) => {
          const [pid, pgid, state] = line.trim().split(/\s+/)
          return Number(pgid) === group &&
            Number(pid) !== group &&
            Number(pid) !== probe.pid &&
            !state?.startsWith('Z')
        }))
      })
    } catch {
      resolve(false)
    }
  })
}

function finish(code, signal) {
  finished = true
  clearTimeout(hold)
  const exit = () => {
    if (!signal) process.exit(code ?? 1)
    process.removeAllListeners(signal)
    process.kill(process.pid, signal)
  }
  if (process.connected) process.send({ kind: 'quiescent' }, exit)
  else exit()
}

async function finishAfterTree(code, signal) {
  while (!(await groupIsQuiet())) {
    stop()
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  finish(code, signal)
}

function spawnFailed(error) {
  const done = () => finishAfterTree(127, null)
  if (process.connected) {
    process.send({ kind: 'target-error', code: error.code, message: error.message }, done)
  } else {
    void done()
  }
}

for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.on(signal, stop)
process.on('${FORCE_SIGNAL}', () => signalOwnedGroup('SIGKILL'))
process.on('disconnect', stop)
process.once('message', ({ program, args, env }) => {
  if (stopping) return
  try {
    const child = spawn(program, args, { env, stdio: ['inherit', 'inherit', 'inherit', 'ignore'] })
    child.once('error', spawnFailed)
    child.once('exit', (code, signal) => void finishAfterTree(code, signal))
  } catch (error) {
    spawnFailed(error)
  }
})
`

export function spawnMacosCaptureGuardian(
  spec: ProcessSpec,
  spawn: (spec: ProcessSpec) => ChildProcess
): ChildProcess {
  const child = spawn({
    program: process.execPath,
    args: ['--eval', GUARDIAN],
    cwd: spec.cwd,
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    detached: true,
    macosExecHandoff: true
  })
  child.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('kind' in message)) {
      return
    }
    if (message.kind === 'quiescent') {
      quietGuardians.add(child)
    } else if (
      message.kind === 'target-error' &&
      'message' in message &&
      typeof message.message === 'string'
    ) {
      const error = new Error(message.message)
      if ('code' in message && typeof message.code === 'string') {
        Object.assign(error, { code: message.code })
      }
      child.emit('error', error)
    }
  })
  child.once('spawn', () => {
    child.send(
      { program: spec.program, args: spec.args ?? [], env: spec.env ?? process.env },
      (error) => {
        if (error) {
          child.kill()
          child.emit('error', error)
        }
      }
    )
  })
  return child
}

const quietGuardians = new WeakSet<ChildProcess>()
const groupProofs = new WeakMap<ChildProcess, Promise<boolean>>()

export function verifyMacosCaptureTree(child: ChildProcess): Promise<boolean> {
  if (quietGuardians.has(child) || !child.pid) {
    return Promise.resolve(true)
  }
  let proof = groupProofs.get(child)
  if (!proof) {
    proof = waitForPosixProcessGroupQuiescence(child.pid, '/bin/ps')
    groupProofs.set(child, proof)
    void proof.finally(() => groupProofs.delete(child))
  }
  return proof
}

export function forceMacosCaptureTree(child: ChildProcess): Promise<boolean> {
  if (!quietGuardians.has(child)) {
    child.kill(FORCE_SIGNAL)
  }
  return verifyMacosCaptureTree(child)
}

export function macosCaptureTerminationError(): Error {
  return Object.assign(new Error('The subprocess group did not report termination.'), {
    code: 'termination_unverified'
  })
}
