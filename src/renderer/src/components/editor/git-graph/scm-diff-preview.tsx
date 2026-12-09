import { Suspense, useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { detectLanguage } from '@/lib/language-detect'
import { translate } from '@/i18n/i18n'
import { callScm, type ScmClient } from '@/runtime/runtime-scm-client'
import type { GitDiffResult } from '../../../../../shared/git-diff-compare-types'
import type { GitScmOperation } from '../../../../../shared/git-graph-types'
import { DiffViewer, ImageDiffViewer } from '../editor-lazy-views'

export type ScmDiffRequest = Extract<GitScmOperation, { kind: 'file-diff' | 'commit-diff' }>

export function ScmDiffPreview({
  client,
  request,
  onClose
}: {
  client: ScmClient
  request: ScmDiffRequest
  onClose: () => void
}): React.JSX.Element {
  const [diff, setDiff] = useState<GitDiffResult>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    void callScm(client, request, controller.signal)
      .then((reply) => {
        if (!controller.signal.aborted && reply.kind === 'file-diff') {
          setDiff(reply.diff)
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      })
    return () => controller.abort()
  }, [client, request])
  const filePath = request.filePath
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent className="flex h-[80vh] max-w-[85vw] min-h-0 flex-col sm:max-w-[85vw]">
        <DialogHeader>
          <DialogTitle className="truncate font-mono">{filePath}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden">
          <Suspense
            fallback={
              <p className="p-3 text-sm text-muted-foreground">
                {translate('scmGraph.loadingDiff', 'Loading diff…')}
              </p>
            }
          >
            {error ? (
              <p role="alert" className="p-3 text-sm text-destructive">
                {error}
              </p>
            ) : !diff ? (
              <p role="status" className="p-3 text-sm text-muted-foreground">
                {translate('scmGraph.loadingDiff', 'Loading diff…')}
              </p>
            ) : diff.kind === 'text' ? (
              <DiffViewer
                modelKey={`scm:${JSON.stringify([client.scope, request])}`}
                originalContent={diff.originalContent}
                modifiedContent={diff.modifiedContent}
                largeDiffRenderLimit={diff.largeDiffRenderLimit}
                filePath={filePath}
                relativePath={filePath}
                language={detectLanguage(filePath)}
                sideBySide
                editable={false}
              />
            ) : diff.isImage ? (
              <ImageDiffViewer
                filePath={filePath}
                originalContent={diff.originalContent}
                modifiedContent={diff.modifiedContent}
                mimeType={diff.mimeType}
                sideBySide
              />
            ) : (
              <p className="p-3 text-sm text-muted-foreground">
                {translate('scmGraph.binaryFile', 'Binary file changed.')}
              </p>
            )}
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  )
}
