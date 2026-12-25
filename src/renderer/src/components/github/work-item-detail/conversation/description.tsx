import React, { useState } from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import CommentMarkdown from '@/components/sidebar/CommentMarkdown'
import {
  resolveGitHubBodyDraft,
  shouldSyncGitHubBodyDraft
} from '@/components/github-body-draft-state'
import { reconcileGitHubComposerMarkdown } from '@/components/github/github-composer-source-reconcile'
import { ReviewLoading } from '@/components/review-loading'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-item-types'
import type { MentionOption } from '../mentions/options'
import { ConversationBodyInput } from './body-input'
import type { ConversationThread } from './conversation-thread'
import type { GitHubAttachmentImageUrls } from '../../../../../../shared/github/attachment-images'

/** The body of an issue or pull request, with its own edit draft. */
export function ConversationDescription({
  item,
  body,
  attachmentImageUrls,
  canEdit,
  richEditor,
  loading,
  detailsLoaded,
  mentionOptions,
  markdownGitHubRepo,
  onSave
}: {
  item: GitHubWorkItem
  body: string
  attachmentImageUrls?: GitHubAttachmentImageUrls
  canEdit: boolean
  richEditor: boolean
  loading: boolean
  detailsLoaded: boolean
  mentionOptions: MentionOption[]
  markdownGitHubRepo: ConversationThread['markdownGitHubRepo']
  /** Resolves true once GitHub accepted the new body. */
  onSave: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const [draft, setDraft] = useState(body)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const resolvedDraft = resolveGitHubBodyDraft(draft, body, editing)
  if (shouldSyncGitHubBodyDraft(draft, body, editing)) {
    // Why: a background refresh can change the body while the editor is closed; reconcile before paint so reopening never sees a stale draft.
    setDraft(resolvedDraft)
  }
  const changed = resolvedDraft !== body

  const setEditingFromBody = (next: boolean): void => {
    setDraft(body)
    setEditing(next)
  }
  const save = async (): Promise<void> => {
    if (saving || !changed) {
      return
    }
    setSaving(true)
    const saved = await onSave(
      richEditor ? reconcileGitHubComposerMarkdown(body, resolvedDraft) : resolvedDraft
    )
    setSaving(false)
    if (saved) {
      setEditing(false)
    }
  }

  return (
    <div className="rounded-lg border border-border/50 bg-card shadow-xs">
      <div className="flex items-center gap-2 border-b border-border/50 px-3 py-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {item.author ?? translate('auto.components.PullRequestPage.77d9388fb0', 'unknown')}
        </span>
        <span>
          {translate('auto.components.PullRequestPage.169a93b29a', 'updated')}{' '}
          {formatRelativeTime(item.updatedAt)}
        </span>
        {canEdit && !loading && detailsLoaded ? (
          editing ? (
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="gap-1.5"
                disabled={saving}
                onClick={() => setEditingFromBody(false)}
              >
                <X className="size-3.5" />
                {translate('auto.components.PullRequestPage.6591b1fa82', 'Cancel')}
              </Button>
              <Button
                type="button"
                size="xs"
                className="gap-1.5"
                disabled={saving || !changed}
                onClick={() => void save()}
              >
                {saving ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
                {translate('auto.components.PullRequestPage.4a337ac05f', 'Save')}
              </Button>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="ml-auto size-7"
                  onClick={() => setEditingFromBody(true)}
                  aria-label={translate(
                    'auto.components.PullRequestPage.da9aaa8bcf',
                    'Edit description'
                  )}
                >
                  <Pencil className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {translate('auto.components.PullRequestPage.da9aaa8bcf', 'Edit description')}
              </TooltipContent>
            </Tooltip>
          )
        ) : null}
      </div>
      <div className="px-4 py-4 text-[14px] leading-relaxed text-foreground">
        {loading && !detailsLoaded ? (
          <ReviewLoading section="description" />
        ) : editing ? (
          <ConversationBodyInput
            richEditor={richEditor}
            size="description"
            value={resolvedDraft}
            onChange={setDraft}
            onSubmit={() => void save()}
            onCancel={() => setEditingFromBody(false)}
            placeholder={translate('auto.components.PullRequestPage.778683ec84', 'Description')}
            disabled={saving}
            autoFocus
            mentionOptions={mentionOptions}
          />
        ) : body.trim() ? (
          <CommentMarkdown
            content={body}
            attachmentImageUrls={attachmentImageUrls}
            variant="document"
            githubRepo={markdownGitHubRepo}
            className="min-w-0 max-w-full overflow-hidden break-words text-[14px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
          />
        ) : (
          <span className="italic text-muted-foreground">
            {translate('auto.components.PullRequestPage.c8ea6c7c4c', 'No description provided.')}
          </span>
        )}
      </div>
    </div>
  )
}
