// A process that writes down which one it is, for another to ask later whether it still runs.

import { isProcessAlive } from '../daemon/daemon-process-inspection'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimesMs
} from './agent-session-process-identity-probe'

/** Ids are used again, but a process that got this one later also started later. */
export type SelfNamedProcess = { pid: number; startedBy: number }

/** The time is taken once this process runs, so it can only be too late and never too early. */
export const thisProcess = (): SelfNamedProcess => ({
  pid: process.pid,
  startedBy: Math.round(performance.timeOrigin)
})

/** Whether each still runs; one that cannot be told counts as running. */
export async function areSelfNamedProcessesRunning(
  processes: readonly SelfNamedProcess[]
): Promise<boolean[]> {
  const present = processes.filter(({ pid }) => isProcessAlive(pid))
  const starts = await readProcessStartTimesMs(present.map(({ pid }) => pid))
  return processes.map(
    (named) =>
      present.includes(named) &&
      (starts.get(named.pid) ?? 0) <= named.startedBy + PROCESS_START_TIME_TOLERANCE_MS
  )
}
