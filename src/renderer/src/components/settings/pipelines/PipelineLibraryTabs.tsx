import React from 'react'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import type { PipelineLibraryEntry } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'

export function PipelineLibraryTabs({
  entries,
  activeId,
  onSelect
}: {
  entries: readonly PipelineLibraryEntry[]
  activeId: string
  onSelect: (id: string) => void
}): React.JSX.Element | null {
  if (entries.length === 0) {
    return null
  }
  return (
    <Tabs value={activeId} onValueChange={onSelect}>
      <TabsList
        aria-label={translate('settings.pipelines.tabsLabel', 'Pipelines')}
        className="flex-wrap"
      >
        {entries.map((entry) => (
          <TabsTrigger key={entry.id} value={entry.id}>
            <span className="text-xs">{entry.definition?.name.trim() || entry.id}</span>
            {(entry.definition?.defaultFor ?? []).map((kind) => (
              <Badge key={kind} variant="outline" className="h-4">
                <span className="font-mono text-3xs">{kind}</span>
              </Badge>
            ))}
            {!entry.valid || entry.issues.length > 0 ? (
              <span
                className="size-1.5 rounded-full bg-destructive"
                aria-label={translate('settings.pipelines.pipelineHasErrors', 'has errors')}
              />
            ) : null}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
