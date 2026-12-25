// Which process a holder of the spending record is. A computer that slept leaves every holder late
// at once, so lateness alone cannot tell a process that is gone from one that has yet to wake.

import { randomUUID } from 'node:crypto'
import { isProcessAlive } from '../daemon/daemon-process-inspection'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimesMs
} from '../runtime/agent-session-process-identity-probe'

const PROCESS_SUFFIX = /@(\d+)\.(\d+)$/

/** Names this process for as long as it runs, and never another one that gets its id later. */
export const newProcessSpendHolder = (): string =>
  `${randomUUID()}@${process.pid}.${Math.round(performance.timeOrigin)}`

/** False for a holder of an older Quirky, which only its lateness can judge. */
export const namesSpendHolderProcess = (holder: string): boolean => PROCESS_SUFFIX.test(holder)

/** The ones whose process is proven gone; one that cannot be told stays. A process that got the
 *  same id later also started later, which its name cannot: it is taken once the process runs. */
export async function vanishedSpendHolders(holders: readonly string[]): Promise<Set<string>> {
  const named = holders.flatMap((holder) => {
    const [, pid, startedBy] = PROCESS_SUFFIX.exec(holder) ?? []
    return pid ? [{ holder, pid: Number(pid), startedBy: Number(startedBy) }] : []
  })
  const running = named.filter(({ pid }) => isProcessAlive(pid))
  const starts = await readProcessStartTimesMs(running.map(({ pid }) => pid))
  const isStillThere = ({ pid, startedBy }: (typeof named)[number]) =>
    (starts.get(pid) ?? 0) <= startedBy + PROCESS_START_TIME_TOLERANCE_MS
  const alive = new Set(running.filter(isStillThere).map(({ holder }) => holder))
  return new Set(named.map(({ holder }) => holder).filter((holder) => !alive.has(holder)))
}
