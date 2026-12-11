import { setTimeout as delay } from 'node:timers/promises'
import type { QuirkyUninstallSimpleEntry } from '../../shared/uninstall/quirky-uninstall-types'
import { inspectProcessLiveness } from '../daemon/daemon-process-inspection'
import { getAllDaemonAdapters } from '../daemon/daemon-provider-routing'
import {
  getDaemonProvider,
  releaseDaemonRetirementFence,
  requestIdleDaemonRetirement
} from '../daemon/daemon-provider-state'
import { macDaemonJobLabel } from '../daemon/macos-daemon-job-label'
import { releaseMacDaemonJob } from '../daemon/macos-daemon-job-state'
import { listMacDaemonJobVersions } from '../daemon/macos-retired-daemon-jobs'

const DAEMON_EXIT_TIMEOUT_MS = 10_000

export function terminalDaemonUninstallEntry(): QuirkyUninstallSimpleEntry | null {
  return getDaemonProvider() ? { location: '', state: 'present', detail: null } : null
}

export async function stopUninstallTerminalDaemon(
  entry: QuirkyUninstallSimpleEntry | null | undefined,
  userDataPath: string
): Promise<QuirkyUninstallSimpleEntry | null> {
  if (!entry || entry.state === 'removed') {
    return entry ?? null
  }
  const provider = getDaemonProvider()
  if (!provider) {
    return { ...entry, state: 'error', detail: 'The app could not verify the terminal daemon.' }
  }
  const adapters = getAllDaemonAdapters(provider)
  const pids = adapters.map((adapter) => adapter.getLastAuthenticatedDaemonIdentity()?.pid)
  const result = await requestIdleDaemonRetirement().catch((error: unknown) => {
    if (getDaemonProvider() === provider) {
      releaseDaemonRetirementFence()
    }
    throw error
  })
  if (getDaemonProvider() !== provider) {
    return { ...entry, state: 'error', detail: 'The terminal daemon changed during shutdown.' }
  }
  if (result.state !== 'retiring') {
    releaseDaemonRetirementFence()
    const detail =
      result.state === 'busy'
        ? 'Close running terminals, then retry to stop the terminal daemon.'
        : result.state === 'unsupported'
          ? 'An older terminal daemon cannot confirm an idle shutdown; it was left running.'
          : 'The app could not verify that the terminal daemon is idle.'
    return { ...entry, state: 'needs-user', detail }
  }

  // An acknowledgement means admission is closed, not that the process or job has exited.
  const deadline = Date.now() + DAEMON_EXIT_TIMEOUT_MS
  if (pids.some((pid) => pid === undefined)) {
    return { ...entry, state: 'error', detail: 'The app could not confirm terminal daemon exit.' }
  }
  while (pids.some((pid) => pid !== undefined && inspectProcessLiveness(pid).status !== 'exited')) {
    if (Date.now() >= deadline) {
      return { ...entry, state: 'error', detail: 'The app could not confirm terminal daemon exit.' }
    }
    await delay(100)
  }
  if (getDaemonProvider() !== provider) {
    return { ...entry, state: 'error', detail: 'The terminal daemon changed during shutdown.' }
  }
  if (process.platform === 'darwin') {
    const generations = await listMacDaemonJobVersions(userDataPath)
    for (const generation of generations) {
      const service = `gui/${process.getuid?.()}/${macDaemonJobLabel(userDataPath, generation)}`
      if (!(await releaseMacDaemonJob(service, deadline))) {
        return { ...entry, state: 'error', detail: 'A terminal daemon job could not be retired.' }
      }
    }
  }
  return { ...entry, state: 'removed', detail: null }
}
