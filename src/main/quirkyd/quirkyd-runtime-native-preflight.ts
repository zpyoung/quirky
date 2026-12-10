import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PtySpawnHealthTimeoutError,
  PTY_SPAWN_HEALTH_TIMEOUT_MS,
  runPtySpawnHealthProbe
} from '../daemon/pty-subprocess/spawn-preflight'
import { WatcherProcessSupervisor } from '../ipc/parcel-watcher-process-supervisor'
import { isWatcherProcessFailure } from '../ipc/parcel-watcher-process-failure'
import { resolveWatcherProcessEntryPath } from '../ipc/parcel-watcher-entry-path'
import { resolveQuirkydInstallRoot } from './quirkyd-app-paths'

/** The candidate process owns disposable PTY and watcher probes before it touches user state. */
export async function preflightQuirkydNativeRuntime(
  options: { nativeFeatures?: boolean } = {}
): Promise<void> {
  // Runtime health checks can degrade independently; artifact qualification remains strict.
  if (options.nativeFeatures === false) {
    return
  }
  await preflightQuirkydPtyRuntime()
  const directory = await mkdtemp(join(tmpdir(), 'quirky-native-ready-'))
  const supervisor = new WatcherProcessSupervisor({
    entryPath: resolveWatcherProcessEntryPath(resolveQuirkydInstallRoot(), false),
    useInProcessVitestFallback: false
  })
  const cancellation = new AbortController()
  let subscription: { unsubscribe(): Promise<void> } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    let resolveDelivery: () => void = () => {}
    let rejectDelivery: (error: unknown) => void = () => {}
    const delivered = new Promise<void>((resolve, reject) => {
      resolveDelivery = resolve
      rejectDelivery = reject
    })
    // A native callback can fail while subscribe is pending.
    void delivered.catch(() => {})
    timer = setTimeout(() => {
      const error = new Error('Bundled file watcher readiness timed out')
      cancellation.abort(error)
      rejectDelivery(error)
    }, 5_000)
    try {
      subscription = await supervisor.subscribe(
        directory,
        (error, events) => {
          if (error) {
            rejectDelivery(error)
          } else if (events.some((event) => event.path === join(directory, 'ready'))) {
            resolveDelivery()
          }
        },
        {},
        { signal: cancellation.signal, subscribeTimeoutMs: 5_000, onTerminalError: rejectDelivery }
      )
    } catch (error) {
      // The supervisor reports our own abort as a generic failure; surface why we aborted.
      throw isWatcherProcessFailure(error) && error.code === 'subscribe_aborted'
        ? withInotifyHint(cancellation.signal.reason)
        : error
    }
    await writeFile(join(directory, 'ready'), '')
    await delivered
  } finally {
    clearTimeout(timer)
    try {
      await subscription?.unsubscribe()
    } finally {
      supervisor.dispose()
      await rm(directory, { recursive: true, force: true })
    }
  }
}

// A Linux watcher with no free inotify instance hangs in subscribe() instead of failing with EMFILE.
function withInotifyHint(reason: unknown): unknown {
  if (process.platform !== 'linux' || !(reason instanceof Error)) {
    return reason
  }
  return new Error(
    `${reason.message}; the inotify instance limit (fs.inotify.max_user_instances) may be exhausted. ` +
      'Raise it in /etc/sysctl.d to persist (a plain sysctl -w is lost when the host restarts)'
  )
}

/** Retries once only after a timeout; a spawn error or non-zero exit fails immediately. */
export async function preflightQuirkydPtyRuntime(): Promise<void> {
  try {
    await runPtySpawnHealthProbe(PTY_SPAWN_HEALTH_TIMEOUT_MS)
  } catch (error) {
    if (!(error instanceof PtySpawnHealthTimeoutError)) {
      throw error
    }
    await runPtySpawnHealthProbe(PTY_SPAWN_HEALTH_TIMEOUT_MS)
  }
}
