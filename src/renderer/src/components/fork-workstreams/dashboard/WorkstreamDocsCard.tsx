import { FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { CONTEXT_DOCS, openDoc } from '../workstream-context-docs'

/** Links to the brief, plan and log in the workstream's home folder. */
export function WorkstreamDocsCard({ workstream }: { workstream: Workstream }): React.JSX.Element {
  return (
    <Card data-testid="workstream-docs-card">
      <CardHeader>
        <CardTitle>
          {translate('components.fork-workstreams.dashboard.docsTitle', 'Workstream docs')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-2">
          {CONTEXT_DOCS.map(({ doc, fileName }) => (
            <Button
              key={doc}
              type="button"
              variant="outline"
              size="sm"
              data-doc={doc}
              onClick={() => openDoc(workstream, fileName)}
            >
              <FileText aria-hidden="true" />
              {fileName}
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
