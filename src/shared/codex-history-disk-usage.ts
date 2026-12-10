export type CodexHistoryDiskUsage = {
  bytes: number
  /** False if the scan could only establish a lower bound. */
  complete: boolean
}
