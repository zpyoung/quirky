import { spawn, type ChildProcess } from 'node:child_process'
import { childProcessHasExited, killRoot, unrefTimeout } from './child-state'
import { admitProcessTreeKill } from './process-tree-kill-gate'
import {
  startWindowsTreeKill,
  trackedWindowsTreeKill,
  waitForWindowsTreeKill
} from './windows-tree-kill'

export { childProcessHasExited } from './child-state'

const probeTimeoutMs = 2_000

function groupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return !(error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH')
  }
}

export function signalProcessTree(child: ChildProcess, signal?: NodeJS.Signals): Promise<boolean> {
  const pid = child.pid
  if (!pid) {
    killRoot(child, signal)
    return Promise.resolve(true)
  }

  const windows = process.platform === 'win32'
  if (windows) {
    const tracked = trackedWindowsTreeKill(child)
    if (tracked) {
      return waitForWindowsTreeKill(tracked)
    }
  }

  const scope = windows ? 'win-taskkill-tree' : 'posix-process-group'
  // Windows can reuse the root PID once the child exits.
  if (
    (windows && childProcessHasExited(child)) ||
    !admitProcessTreeKill({ pid, site: 'run-process-tree', scope })
  ) {
    killRoot(child, signal)
    return Promise.resolve(false)
  }

  if (windows) {
    return waitForWindowsTreeKill(startWindowsTreeKill(child, pid, () => killRoot(child, signal)))
  }
  try {
    process.kill(-pid, signal)
    return Promise.resolve(true)
  } catch {
    return Promise.resolve(!groupExists(pid))
  }
}

export async function forceTerminateProcessTree(child: ChildProcess): Promise<boolean> {
  if (!(await signalProcessTree(child, 'SIGKILL'))) {
    return false
  }
  const pid = child.pid
  if (process.platform === 'win32' || !pid) {
    return true
  }

  return waitForPosixProcessGroupQuiescence(pid)
}

export async function waitForPosixProcessGroupQuiescence(pid: number, ps = 'ps'): Promise<boolean> {
  const deadline = Date.now() + probeTimeoutMs
  while (true) {
    if ((await probeGroup(pid, ps)) ?? !groupExists(pid)) {
      return true
    }
    if (Date.now() >= deadline) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function probeGroup(pid: number, ps: string): Promise<boolean | null> {
  return new Promise((resolve) => {
    let probe: ChildProcess
    try {
      probe = spawn(ps, ['-axo', 'pgid=,state='], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        shell: false
      })
    } catch {
      resolve(null)
      return
    }

    let output = ''
    let overflow = false
    let pending = true
    const deadline = unrefTimeout(() => {
      probe.kill()
      finish(null)
    }, probeTimeoutMs)
    function finish(result: boolean | null) {
      if (!pending) {
        return
      }
      pending = false
      clearTimeout(deadline)
      resolve(result)
    }

    probe.stdout?.on('data', (bytes: Buffer | string) => {
      const text = bytes.toString()
      if (output.length + text.length > 8 * 1024 * 1024) {
        overflow = true
      } else {
        output += text
      }
    })
    probe.stdout?.on('error', () => {})
    probe.once('error', () => finish(null))
    probe.once('close', (code) => {
      if (code !== 0 || overflow) {
        finish(null)
        return
      }
      const alive = output.split('\n').some((line) => {
        const fields = line.trim().match(/^(\d+)\s+(\S+)/)
        return fields && Number(fields[1]) === pid && !fields[2].startsWith('Z')
      })
      finish(!alive)
    })
  })
}
