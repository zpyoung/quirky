import type { ResourceViewAdmission } from '../../shared/resource-view-admission'
import type { MemorySnapshot, StatsSummary } from '../../shared/process-stats-types'

export type StatsApi = {
  getSummary: () => Promise<StatsSummary>
}

export type MemoryApi = {
  getSnapshot: (admission?: ResourceViewAdmission) => Promise<MemorySnapshot>
  resourceWindowVisible: () => Promise<boolean>
  onResourceWindowVisibility: (callback: (visible: boolean) => void) => () => void
}
