import { useMemo, useState } from 'react'
import { ReviewBehaviorList } from '@/components/behavior-review/ReviewBehaviorList'
import { ReviewBehaviorToggle } from '@/components/behavior-review/ReviewBehaviorToggle'
import { useBehaviorDisclosure } from '@/components/behavior-review/use-behavior-disclosure'
import { useHostedReviewBehavior } from '@/components/behavior-review/use-hosted-review-behavior'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import { translate } from '@/i18n/i18n'
import { forgeCredentialTarget } from '@/runtime/forge-credential-target'
import type { GitLabMRFile, GitLabWorkItemDetails } from '../../../../shared/gitlab-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { GitLabFilePatch } from './gitlab-file-patch'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'

function repositoryHost(selector: GitLabDialogRepoSelector | null): RuntimeClientTarget | null {
  try {
    return selector && forgeCredentialTarget(selector)
  } catch {
    // The rest of the sheet already says when the machine isn't known.
    return null
  }
}

/** The changed files of a merge request, with the behavioral changes above them. */
export function GitLabFileList({
  details,
  files,
  repoSelector
}: {
  details: GitLabWorkItemDetails
  files: readonly GitLabMRFile[]
  repoSelector: GitLabDialogRepoSelector | null
}): React.JSX.Element {
  const target = useMemo(() => repositoryHost(repoSelector), [repoSelector])
  const source = repoSelector?.sourceContext
  const behavior = useHostedReviewBehavior({
    target,
    provider: 'gitlab',
    repoId: (source?.provider === 'gitlab' ? source.repoId : null) ?? repoSelector?.repoId,
    number: details.item.number,
    baseSha: details.baseSha,
    headSha: details.headSha
  })
  const { toggle } = useBehaviorDisclosure(behavior)
  const [shown, setShown] = useState<{ versions: string; cited: CitedPassages } | null>(null)
  const cited = behavior?.open && shown?.versions === behavior.key ? shown.cited : null
  return (
    <>
      {behavior && (
        <div className="flex flex-col items-end">
          <ReviewBehaviorToggle {...toggle} />
        </div>
      )}
      {behavior?.open && (
        <section
          aria-label={translate('components.behaviorReview.list.title', 'Behavioral changes')}
          className="sticky top-0 z-10 max-h-56 overflow-y-auto rounded-md border border-border bg-background py-2 scrollbar-sleek"
        >
          <ReviewBehaviorList
            behavior={behavior}
            files={files}
            onShowInDiff={(passages) => setShown({ versions: behavior.key, cited: passages })}
          />
        </section>
      )}
      <div className="space-y-2">
        {files.map((file) => (
          <div
            key={file.path}
            role="group"
            aria-label={file.path}
            className="rounded-md border border-border/50 bg-muted/10"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-2">
              <div className="min-w-0">
                <div className="break-all font-mono text-xs text-foreground">{file.path}</div>
                {file.oldPath ? (
                  <div className="break-all font-mono text-[11px] text-muted-foreground">
                    {translate('auto.components.GitLabItemDialog.a7eb4f4916', 'from')}{' '}
                    {file.oldPath}
                  </div>
                ) : null}
              </div>
              <div className="shrink-0 text-[11px] text-muted-foreground">
                <span className="text-git-decoration-added">+{file.additions}</span>{' '}
                <span className="text-git-decoration-deleted">-{file.deletions}</span>
              </div>
            </div>
            {file.diff ? (
              <GitLabFilePatch patch={file.diff} cited={cited?.path === file.path ? cited : null} />
            ) : (
              <div className="px-3 py-3 text-xs text-muted-foreground">
                {translate(
                  'auto.components.GitLabItemDialog.007423f585',
                  'Diff content unavailable.'
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  )
}
