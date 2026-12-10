import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, constants as fsConstants, openSync } from 'node:fs'
import { constants as osConstants, userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDirectInvocation } from './script-entry-detection.mjs'

const SCRIPT = import.meta.filename
const LOCK_FD = 9
const BUSY_EXIT = 75
const GROUP_ENV = 'QUIRKY_LOCAL_CHECK_PROCESS_GROUP'
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']
const localScope = new AsyncLocalStorage()

// These processes share one open file description, so the kernel lock survives the helper's exit.
const PERL_FLOCK = `
  use Errno qw(EINTR EWOULDBLOCK);
  use Fcntl qw(LOCK_EX LOCK_NB);
  open(my $fd, '<&=9') or die "cannot use inherited lock fd: $!\\n";
  until (flock($fd, LOCK_EX | LOCK_NB)) {
    next if $! == EINTR;
    exit ${BUSY_EXIT} if $! == EWOULDBLOCK;
    die "flock: $!\\n";
  }
`

function lockPath() {
  return join(userInfo().homedir, '.quirky-local-check.lock')
}

function lockStdio(fd, standard = ['inherit', 'inherit', 'inherit']) {
  return [...standard, ...Array(LOCK_FD - standard.length).fill('ignore'), fd]
}

function acquireLock() {
  const fd = openSync(
    lockPath(),
    fsConstants.O_CREAT | fsConstants.O_RDWR | fsConstants.O_NOFOLLOW,
    0o600
  )
  try {
    const options = { stdio: lockStdio(fd, ['ignore', 'ignore', 'pipe']), encoding: 'utf8' }
    let result = spawnSync('/usr/bin/lockf', ['-s', '-t', '0', String(LOCK_FD)], options)
    // Older macOS lockf only accepts a path and a command (and drops its lock FD in that child).
    if (result.status === 64 || result.error?.code === 'ENOENT') {
      result = spawnSync('/usr/bin/perl', ['-e', PERL_FLOCK], options)
    }
    if (result.status === BUSY_EXIT) {
      throw Object.assign(
        new Error(
          'Local check deferred: another Quirky check is running for this macOS user. Use CI instead.'
        ),
        { code: 'LOCAL_CHECK_BUSY', exitCode: BUSY_EXIT }
      )
    }
    if (result.status !== 0) {
      const detail =
        result.error?.message ?? (result.stderr?.trim() || result.signal || result.status)
      throw new Error(`Could not acquire the local check lock: ${detail}`)
    }
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function needsLocalLock() {
  return (
    process.platform === 'darwin' &&
    !(process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted')
  )
}

function inSupervisedGroup() {
  const group = process.env[GROUP_ENV]
  if (!group) {
    return false
  }
  // Ordinary Node spawns drop extra FDs. Reentry is cooperative and scoped to the actual group.
  const result = spawnSync('/bin/ps', ['-o', 'pgid=', '-p', String(process.pid)], {
    encoding: 'utf8'
  })
  return result.status === 0 && result.stdout.trim() === group
}

/**
 * An imported action holds the lock until it settles. Use entrypoint mode for executable scripts:
 * it reruns the entry in a supervised group so foreground subprocesses stay locked after exit.
 */
export async function withLocalCheckLock(action, { entrypoint = false } = {}) {
  const lockNeeded = needsLocalLock() && !inSupervisedGroup() && localScope.getStore()?.fd == null
  if (entrypoint) {
    if (lockNeeded) {
      return await runCli([process.execPath, ...process.execArgv, ...process.argv.slice(1)])
    }
    const result = await action()
    if (typeof result === 'number') {
      process.exitCode = result
    }
    return process.exitCode ?? 0
  }
  if (!lockNeeded) {
    return await action()
  }

  return await withLockDescriptor(() => action())
}

async function withLockDescriptor(action) {
  const scope = { fd: acquireLock() }
  try {
    return await localScope.run(scope, () => action(scope.fd))
  } finally {
    closeSync(scope.fd)
    scope.fd = null
  }
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') {
      return false
    }
    if (error.code === 'EPERM') {
      return true
    }
    throw error
  }
}

async function waitForChild(child, forward, drainGroup = false) {
  let interrupted
  const handlers = new Map()
  if (forward) {
    for (const signal of FORWARDED_SIGNALS) {
      const handler = () => {
        interrupted ??= signal
        forward(signal)
      }
      handlers.set(signal, handler)
      process.on(signal, handler)
    }
  }
  try {
    const [code, signal] = await once(child, 'exit')
    // The group may outlive its launcher, even after cancellation. Never expire the lock.
    if (drainGroup) {
      while (signalGroup(child.pid, 0)) {
        await delay(25)
      }
    }
    return { code, signal: interrupted ?? signal }
  } finally {
    for (const [signal, handler] of handlers) {
      process.removeListener(signal, handler)
    }
  }
}

async function supervise(command, fd) {
  // This detached supervisor owns the lock independently of the calling launcher. Only
  // foreground descendants belong to this cooperative scope; checks must not daemonize.
  const child = spawn(
    '/bin/sh',
    ['-c', `export ${GROUP_ENV}=$$; exec /usr/bin/nice -n 10 -- "$@"`, 'local-check', ...command],
    {
      detached: true,
      env: { ...process.env, RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS ?? '2' },
      stdio: lockStdio(fd)
    }
  )
  return await waitForChild(child, (signal) => signalGroup(child.pid, signal), true)
}

function applyExitStatus({ code, signal }) {
  if (signal) {
    process.exitCode = 128 + osConstants.signals[signal]
    if (signal === 'SIGPIPE' || signal === 'SIGXFSZ') {
      // Removing libuv's last listener restores the default signal disposition.
      const reset = () => {}
      process.on(signal, reset)
      process.removeListener(signal, reset)
    } else if (signal === 'SIGUSR1' && process.platform === 'darwin') {
      // Node masks SIGUSR1 for its inspector, and exec preserves the mask.
      process.execve(
        '/usr/bin/perl',
        [
          'perl',
          '-MPOSIX=SIG_UNBLOCK,SIGUSR1,sigprocmask',
          '-e',
          '$SIG{USR1} = "DEFAULT"; sigprocmask(SIG_UNBLOCK, POSIX::SigSet->new(SIGUSR1)); kill "USR1", $$'
        ],
        {}
      )
    } else if (signal === 'SIGUSR1') {
      return process.exitCode
    }
    process.kill(process.pid, signal)
  } else {
    process.exitCode = code
  }
  return process.exitCode
}

async function runCli(command, superviseMode = false) {
  try {
    let result
    const local = needsLocalLock()
    if (local && !inSupervisedGroup()) {
      if (superviseMode) {
        result = await withLockDescriptor((fd) => supervise(command, fd))
      } else {
        const guardian = spawn(process.execPath, [SCRIPT, '--supervise', ...command], {
          detached: true,
          stdio: 'inherit'
        })
        result = await waitForChild(guardian, (signal) => guardian.kill(signal))
      }
    } else {
      const child = spawn(command[0], command.slice(1), { stdio: 'inherit' })
      result = await waitForChild(child, local ? undefined : (signal) => child.kill(signal))
    }
    return applyExitStatus(result)
  } catch (error) {
    console.error(error.message)
    process.exitCode = error.exitCode ?? (error.code === 'ENOENT' ? 127 : 1)
    return process.exitCode
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const [, , mode, ...command] = process.argv
  if ((mode !== '--' && mode !== '--supervise') || command.length === 0) {
    console.error('Usage: node local-check-lock.mjs -- <command> [args]')
    process.exitCode = 64
  } else {
    await runCli(command, mode === '--supervise')
  }
}
