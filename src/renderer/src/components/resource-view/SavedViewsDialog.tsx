import { useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { captureWorkspaceId, useWorkspaceCaptureReviewers } from '@/lib/plugin-capture-offer'
import { useWorktreeProjectTarget } from '@/runtime/use-worktree-runtime-target'
import { useAppStore } from '@/store'
import {
  changeResourceView,
  resourceViewRows,
  type ResourceViewRow
} from '../../../../shared/plugins/resource-view-client'
import type { ResourceViewEntry } from '../../../../shared/plugins/resource-view-review'
import {
  describeViewDecision,
  describeViewEntry,
  describeViewTrouble
} from '../../../../shared/plugins/resource-view-wording'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { CaptureButtons } from '../plugin-capture/CaptureButtons'
import { ResourceViewPanel } from './ResourceViewPanel'
import { resourceViewPort, useResourceViewList } from './use-resource-views'

/** The views that agents proposed or the owner saved for one workspace's project. */
export default function SavedViewsDialog(): React.JSX.Element | null {
  const modalData = useAppStore((state) => state.modalData)
  const closeModal = useAppStore((state) => state.closeModal)
  const workspace = typeof modalData.worktreeId === 'string' ? modalData.worktreeId : null
  const target = useWorktreeProjectTarget(workspace)
  if (!workspace || !target) {
    return null
  }
  return (
    <Dialog open onOpenChange={(open) => !open && closeModal()}>
      <DialogContent className="sm:max-w-2xl" scrollable>
        <div className="flex min-w-0 flex-col gap-1 pr-6">
          <DialogTitle>
            {translate('components.pluginTab.resourceView.title', 'Saved views')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.pluginTab.resourceView.description',
              'Read-only views that agents composed for this project. Only you can save, change or remove one.'
            )}
          </DialogDescription>
        </div>
        <SavedViews
          target={target}
          workspace={workspace}
          initialViewId={typeof modalData.viewId === 'string' ? modalData.viewId : null}
        />
      </DialogContent>
    </Dialog>
  )
}

const savedKey = (viewId: string) => `${viewId}:false`
const keyOf = ({ entry, proposal }: ResourceViewRow) =>
  proposal ? `${entry.viewId}:true` : savedKey(entry.viewId)

function SavedViews({
  target,
  workspace,
  initialViewId
}: {
  target: RuntimeClientTarget
  workspace: string
  /** The saved view to show first, or null for the list. */
  initialViewId: string | null
}) {
  const { answer, refresh } = useResourceViewList(target, workspace)
  const [openKey, setOpenKey] = useState(initialViewId && savedKey(initialViewId))
  const [leftKey, setLeftKey] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<string | null>(null)
  const rows = answer && !('status' in answer) ? resourceViewRows(answer.views) : []
  const open = rows.find((row) => keyOf(row) === openKey)

  const leave = (text: string | null) => {
    setLeftKey(openKey)
    setOpenKey(null)
    setOutcome(text)
    refresh()
  }
  const change = async (entry: ResourceViewEntry, restore?: number) => {
    if (entry.revision !== null) {
      const { viewId, revision } = entry
      const settled = await changeResourceView(
        resourceViewPort(target),
        { workspace },
        { viewId, revision, ...(restore === undefined ? {} : { restore }) }
      )
      leave(describeViewDecision(settled, translate))
    }
  }

  if (open) {
    const { entry, proposal } = open
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          autoFocus
          onClick={() => leave(null)}
        >
          <ChevronLeft />
          {translate('components.pluginTab.resourceView.back', 'All views')}
        </Button>
        <ResourceViewPanel
          key={openKey}
          target={target}
          place={{ workspace }}
          viewId={entry.viewId}
          shows={proposal ? 'proposal' : 'saved'}
          onDecided={leave}
        />
        {proposal ? null : (
          <SavedViewActions
            key={entry.revision}
            entry={entry}
            localWorkspace={target.kind === 'local' ? workspace : null}
            change={change}
          />
        )}
      </div>
    )
  }
  const notice =
    answer === null
      ? translate('components.pluginTab.resourceView.loadingList', 'Loading views…')
      : 'status' in answer
        ? describeViewTrouble(answer, translate)
        : rows.length === 0
          ? translate(
              'components.pluginTab.resourceView.empty',
              'No views yet. An agent with a plugin that offers them can propose one in its chat.'
            )
          : null
  return (
    <div className="min-w-0">
      <div role="status" className="text-sm text-muted-foreground">
        {outcome ? <p className="pb-2 text-foreground">{outcome}</p> : null}
        {notice ? <p>{notice}</p> : null}
      </div>
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={keyOf(row)}>
            <Button
              variant="ghost"
              className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal text-left"
              autoFocus={keyOf(row) === leftKey}
              onClick={() => {
                setOutcome(null)
                setOpenKey(keyOf(row))
              }}
            >
              <span className="max-w-full break-words">{row.entry.title}</span>
              <span className="max-w-full break-words text-xs font-normal text-muted-foreground">
                {describeViewEntry(row, translate)}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function SavedViewActions({
  entry,
  localWorkspace,
  change
}: {
  entry: ResourceViewEntry
  /** Null when another host keeps the view, since captures are for this Mac only. */
  localWorkspace: string | null
  change: (entry: ResourceViewEntry, restore?: number) => Promise<void>
}) {
  const [isRemoving, setIsRemoving] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const reviewers = useWorkspaceCaptureReviewers(localWorkspace).filter(({ recordsFrom }) =>
    recordsFrom.includes(entry.pluginKey)
  )
  const run = (restore?: number) => {
    setIsBusy(true)
    void change(entry, restore)
  }
  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-4 text-sm">
      {entry.earlier.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-1">
          <h4 className="font-medium">
            {translate('components.pluginTab.resourceView.earlier', 'Earlier versions')}
          </h4>
          <ul className="flex flex-col gap-1">
            {entry.earlier.map(({ revision, savedAt, title }) => (
              <li key={revision} className="flex min-w-0 items-center justify-between gap-3">
                <span className="min-w-0 break-words text-muted-foreground">
                  {translate(
                    'components.pluginTab.resourceView.earlierVersion',
                    'Version {{revision}}: {{title}}, saved {{time}}',
                    { revision, title, time: new Date(savedAt).toLocaleString(getIntlLocale()) }
                  )}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={isBusy}
                  aria-label={translate(
                    'components.pluginTab.resourceView.restoreVersion',
                    'Bring back version {{revision}}',
                    { revision }
                  )}
                  onClick={() => run(revision)}
                >
                  {translate('components.pluginTab.resourceView.restore', 'Bring back')}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {isRemoving ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p role="alert">
            {translate(
              'components.pluginTab.resourceView.removeExplain',
              'Remove this view and its earlier versions? Its runs, chat and plugins stay as they are.'
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={isBusy}
              autoFocus
              onClick={() => run()}
            >
              {translate('components.pluginTab.resourceView.remove', 'Remove view')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isBusy}
              onClick={() => setIsRemoving(false)}
            >
              {translate('components.pluginTab.resourceView.keep', 'Keep it')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={isBusy} onClick={() => setIsRemoving(true)}>
            {translate('components.pluginTab.resourceView.remove', 'Remove view')}
          </Button>
          <CaptureButtons
            reviewers={reviewers}
            offer={() => ({
              title: entry.title,
              workspaceId: captureWorkspaceId(localWorkspace ?? ''),
              source: {
                kind: 'record',
                pluginKey: entry.pluginKey,
                type: 'view',
                id: entry.viewId,
                revision: String(entry.revision)
              }
            })}
          />
        </div>
      )}
    </div>
  )
}
