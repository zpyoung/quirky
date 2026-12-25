// Which process a holder of the spending record is. A computer that slept leaves every holder late
// at once, so lateness alone cannot tell a process that is gone from one that has yet to wake.

import { randomUUID } from 'node:crypto'
import { areSelfNamedProcessesRunning, thisProcess } from '../runtime/self-named-process'

const PROCESS_SUFFIX = /@(\d+)\.(\d+)$/

/** Names this process for as long as it runs, and never another one that gets its id later. */
export const newProcessSpendHolder = (): string => `${randomUUID()}${ownSuffix()}`

const ownSuffix = (): string => {
  const { pid, startedBy } = thisProcess()
  return `@${pid}.${startedBy}`
}

/** False for a holder of an older Quirky, which only its lateness can judge. */
export const namesSpendHolderProcess = (holder: string): boolean => PROCESS_SUFFIX.test(holder)

/** The ones whose process is proven gone; one that cannot be told stays. This process keeps one
 *  holder and renews it, so a late one of its own is what a busy record kept it from giving up. */
export async function vanishedSpendHolders(holders: readonly string[]): Promise<Set<string>> {
  const named = holders.filter(namesSpendHolderProcess)
  const areRunning = await areSelfNamedProcessesRunning(
    named.map((holder) => {
      const [, pid, startedBy] = PROCESS_SUFFIX.exec(holder) ?? []
      return { pid: Number(pid), startedBy: Number(startedBy) }
    })
  )
  return new Set(
    named.filter((holder, index) => !areRunning[index] || holder.endsWith(ownSuffix()))
  )
}
