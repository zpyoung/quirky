import { spawn, type ChildProcess } from 'node:child_process'
import { childProcessHasExited, killRoot as stopHelper, unrefTimeout } from './child-state'
import { windowsSystem32Binary } from './windows-system-binary'

export const WINDOWS_TASKKILL_WAIT_MS = 5_000
export const WINDOWS_TASKKILL_DEADLINE_MS = 30_000
export const WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS = 2_000

export type WindowsTreeKillVerdict = 'live' | 'exited' | 'unverifiable'
export type SettledWindowsTreeKillVerdict = Exclude<WindowsTreeKillVerdict, 'live'>
export type WindowsTreeKill = {
  verdict: () => WindowsTreeKillVerdict
  settled: Promise<SettledWindowsTreeKillVerdict>
}

type TaskkillLauncher = (rootPid: number) => ChildProcess
const systemLauncher: TaskkillLauncher = (pid) =>
  spawn(windowsSystem32Binary('taskkill.exe'), ['/pid', String(pid), '/t', '/f'], {
    stdio: 'ignore',
    windowsHide: true,
    shell: false
  })

let launch = systemLauncher
const jobs = new WeakMap<ChildProcess, WindowsTreeKill>()

export function _setWindowsTaskkillLauncherForTests(launcher: TaskkillLauncher | null): void {
  launch = launcher ?? systemLauncher
}

export function trackedWindowsTreeKill(child: ChildProcess): WindowsTreeKill | undefined {
  const job = jobs.get(child)
  if (job?.verdict() !== 'unverifiable') {
    return job
  }
}

export function inFlightWindowsTreeKill(
  child: ChildProcess
): Promise<SettledWindowsTreeKillVerdict> | undefined {
  const job = jobs.get(child)
  if (job?.verdict() === 'live') {
    return job.settled
  }
}

export function startWindowsTreeKill(
  child: ChildProcess,
  rootPid: number,
  killRoot: () => void
): WindowsTreeKill {
  const existing = trackedWindowsTreeKill(child)
  if (existing) {
    return existing
  }

  let state: WindowsTreeKillVerdict = 'live'
  let complete!: (value: SettledWindowsTreeKillVerdict) => void
  const settled = new Promise<SettledWindowsTreeKillVerdict>((resolve) => {
    complete = resolve
  })
  const job = { verdict: () => state, settled }
  jobs.set(child, job)

  let killer: ChildProcess
  let deadline: NodeJS.Timeout | undefined
  let exitDeadline: NodeJS.Timeout | undefined

  function finish(proven: boolean) {
    if (state !== 'live') {
      return
    }
    state = proven ? 'exited' : 'unverifiable'
    clearTimeout(deadline)
    clearTimeout(exitDeadline)
    child.off('exit', onExit)
    if (!proven) {
      killRoot()
    }
    complete(state)
  }

  function abandon() {
    stopHelper(killer)
    finish(false)
  }

  function onExit() {
    exitDeadline ??= unrefTimeout(abandon, WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS)
  }

  try {
    killer = launch(rootPid)
  } catch {
    finish(false)
    return job
  }
  killer.once('error', () => finish(false))
  killer.once('close', (code) => finish(code === 0))
  deadline = unrefTimeout(abandon, WINDOWS_TASKKILL_DEADLINE_MS)
  child.once('exit', onExit)
  if (childProcessHasExited(child)) {
    onExit()
  }
  return job
}

export function waitForWindowsTreeKill(
  kill: WindowsTreeKill,
  waitMs = WINDOWS_TASKKILL_WAIT_MS
): Promise<boolean> {
  if (kill.verdict() !== 'live') {
    return Promise.resolve(kill.verdict() === 'exited')
  }
  return new Promise((resolve) => {
    const timeout = unrefTimeout(() => resolve(false), waitMs)
    void kill.settled.then((result) => {
      clearTimeout(timeout)
      resolve(result === 'exited')
    })
  })
}
