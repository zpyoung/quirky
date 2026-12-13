import React, { Suspense } from 'react'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { lazyWithRetry as lazy } from '@/lib/lazy-with-retry'

const DiffViewer = lazy(() => import('../../editor/DiffViewer'))

/** Inline diff of the live revision against the file on disk, for an edit made outside Quirky. */
export function WorkflowFileDiff({
  workflow,
  live,
  file
}: {
  workflow: string
  live: string
  file: string
}): React.JSX.Element {
  return (
    <div
      data-slot="workflow-file-diff"
      className="h-[260px] overflow-hidden rounded-lg border border-border"
    >
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" />
            {translate('issues.workflows.review.loadingDiff', 'Loading the comparison…')}
          </div>
        }
      >
        <DiffViewer
          modelKey={`issue-workflow-file-diff:${workflow}`}
          originalContent={live}
          modifiedContent={file}
          language="yaml"
          filePath={`${workflow}.yaml`}
          relativePath={`${workflow}.yaml`}
          sideBySide={false}
        />
      </Suspense>
    </div>
  )
}
