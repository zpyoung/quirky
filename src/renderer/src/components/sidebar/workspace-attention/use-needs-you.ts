import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { NeedsYouEntry } from '../../../../../shared/workspace-view/needs-you'
import { selectNeedsYouSet, summarizeNeedsYou, type NeedsYouSummary } from './needs-you'

export function useNeedsYouSet(): ReadonlyMap<string, NeedsYouEntry> {
  return useAppStore(selectNeedsYouSet)
}

export function useNeedsYouSummary(): NeedsYouSummary {
  const set = useNeedsYouSet()
  return useMemo(() => summarizeNeedsYou(set), [set])
}
