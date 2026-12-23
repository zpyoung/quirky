import type { NestedRepoScanResult } from '../../shared/project-group-types'
import { normalizeRuntimePathForComparison } from '../../shared/cross-platform-path'

const MAX_COMPLETED_NESTED_SCAN_RESULTS = 50
const completedScans = new Map<string, NestedRepoScanResult>()

/** Keeps what the user was shown, so an import only accepts repos from that scan. */
export function rememberCompletedNestedRepoScan(scanId: string, scan: NestedRepoScanResult): void {
  completedScans.set(scanId, scan)
  while (completedScans.size > MAX_COMPLETED_NESTED_SCAN_RESULTS) {
    const oldestScanId = completedScans.keys().next().value
    if (!oldestScanId) {
      break
    }
    completedScans.delete(oldestScanId)
  }
}

export function getCompletedNestedRepoScan(
  scanId: string | undefined,
  parentPath: string
): NestedRepoScanResult | undefined {
  const scan = scanId ? completedScans.get(scanId) : undefined
  return scan &&
    normalizeRuntimePathForComparison(scan.selectedPath) ===
      normalizeRuntimePathForComparison(parentPath)
    ? scan
    : undefined
}
