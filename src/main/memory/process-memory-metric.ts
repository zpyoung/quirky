import type { ProcessMemoryMetric } from '../../shared/process-stats-types'

export function getProcessMemoryMetric(): ProcessMemoryMetric {
  return 'rss'
}
