import { useId, type RefObject } from 'react'
import { FolderOpen } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type {
  LocalModuleBindingStatus,
  LocalModuleCommand,
  LocalModulePreview,
  LocalModuleStatus
} from '../../../../shared/local-modules/control'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { LocalModuleDiagnostics, LocalModulePaths } from './LocalModuleBindingRow'

export type LocalModuleDraft = { root: string; selection: string }
export type ReviewedSelection = { details: LocalModulePreview; revision: number }

type SelectionCommand = Extract<LocalModuleCommand, { action: 'preview' | 'attach' }>

export function LocalModuleSelection({
  status,
  busy,
  locked,
  rootInput,
  draft,
  replaceId,
  reviewed,
  onDraftChange,
  onBrowse,
  onCommand,
  onReplace,
  onCancelReplacement
}: {
  status: LocalModuleStatus
  busy: boolean
  locked: boolean
  rootInput: RefObject<HTMLInputElement | null>
  draft: LocalModuleDraft
  replaceId: string | null
  reviewed: ReviewedSelection | null
  onDraftChange: (draft: LocalModuleDraft) => void
  onBrowse: () => Promise<void>
  onCommand: (command: SelectionCommand) => Promise<void>
  onReplace: (binding: LocalModuleBindingStatus) => void
  onCancelReplacement: () => void
}): React.JSX.Element {
  const rootId = useId()
  const selectionId = useId()
  const preview = reviewed?.details
  const previewStale = reviewed !== null && status.revision !== reviewed.revision
  const replacementMissing =
    replaceId !== null && !status.bindings.some(({ id }) => id === replaceId)
  const conflicts = preview?.conflicts
  const soleOwner = conflicts?.[0]?.bindingId
  const replaceConflict =
    soleOwner && conflicts?.every(({ bindingId }) => bindingId === soleOwner)
      ? status.bindings.find(({ id }) => id === soleOwner)
      : undefined
  const canPreview =
    !locked && !replacementMissing && draft.root.trim() !== '' && draft.selection.trim() !== ''
  const canAttach = canPreview && !previewStale && !!preview?.moduleIds.length && !conflicts?.length

  return (
    <div className="space-y-3 border-t border-border/60 pt-3">
      {replaceId && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <p className="break-all">
            {translate('auto.components.settings.LocalModulesPane.replacing', 'Replacing binding:')}{' '}
            <code>{replaceId}</code>
          </p>
          <Button size="xs" variant="ghost" disabled={busy} onClick={onCancelReplacement}>
            {translate(
              'auto.components.settings.LocalModulesPane.cancelReplacement',
              'Cancel replacement'
            )}
          </Button>
          {replacementMissing && (
            <p className="w-full text-muted-foreground">
              {translate(
                'auto.components.settings.LocalModulesPane.replacementMissing',
                'This binding is no longer present. Cancel replacement to attach a new source.'
              )}
            </p>
          )}
        </div>
      )}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (canPreview) {
            void onCommand({ action: 'preview', ...draft, ...(replaceId ? { replaceId } : {}) })
          }
        }}
      >
        <div className="space-y-1">
          <Label htmlFor={rootId}>
            {translate('auto.components.settings.LocalModulesPane.sourceRoot', 'Source root')}
          </Label>
          <div className="flex gap-2">
            <Input
              ref={rootInput}
              id={rootId}
              className="min-w-0 font-mono text-xs"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              value={draft.root}
              onChange={(event) => onDraftChange({ ...draft, root: event.target.value })}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void onBrowse()}
            >
              <FolderOpen />
              {translate('auto.components.settings.LocalModulesPane.browse', 'Browse…')}
            </Button>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor={selectionId}>
            {translate('auto.components.settings.LocalModulesPane.selection', 'Module selection')}
          </Label>
          <p id={`${selectionId}-help`} className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.LocalModulesPane.selectionHelp',
              'Enter a file, folder, or glob relative to the source root.'
            )}
          </p>
          <Input
            id={selectionId}
            aria-describedby={`${selectionId}-help`}
            className="font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
            value={draft.selection}
            onChange={(event) => onDraftChange({ ...draft, selection: event.target.value })}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          variant={canAttach ? 'outline' : 'default'}
          disabled={!canPreview}
        >
          {translate(
            'auto.components.settings.LocalModulesPane.previewSelection',
            'Preview selection'
          )}
        </Button>
      </form>
      {preview && reviewed && (
        <section
          aria-label={translate(
            'auto.components.settings.LocalModulesPane.selectionPreview',
            'Selection preview'
          )}
          className="space-y-3 rounded-md border border-border/60 bg-muted/25 px-3 py-2"
        >
          <h4 className="text-sm font-medium">
            {translate(
              'auto.components.settings.LocalModulesPane.selectionPreview',
              'Selection preview'
            )}
          </h4>
          <p className="text-xs break-all text-muted-foreground">
            <code className="select-text">{preview.root}</code>
          </p>
          <p className="text-xs break-all text-muted-foreground">
            <code className="select-text">{preview.selection}</code>
          </p>
          {preview.moduleIds.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.LocalModulesPane.noMatches',
                'No modules match this selection.'
              )}
            </p>
          ) : (
            <LocalModulePaths
              title={translate(
                'auto.components.settings.LocalModulesPane.selectedModules',
                'Selected modules'
              )}
              paths={preview.moduleIds}
            />
          )}
          <LocalModulePaths
            title={translate(
              'auto.components.settings.LocalModulesPane.affectedImporters',
              'Affected importers'
            )}
            paths={preview.impactedModuleIds}
          />
          {!!conflicts?.length && (
            <div className="space-y-1">
              <p className="text-xs font-medium">
                {translate(
                  'auto.components.settings.LocalModulesPane.conflicts',
                  'Ownership conflicts'
                )}
              </p>
              <ul className="scrollbar-sleek max-h-40 space-y-1 overflow-y-auto text-xs break-all text-muted-foreground">
                {conflicts.map(({ moduleId, bindingId }) => (
                  <li key={`${moduleId}:${bindingId}`} className="font-mono select-text">
                    {translate(
                      'auto.components.settings.LocalModulesPane.ownershipConflict',
                      '{{moduleId}} is owned by {{bindingId}}',
                      { moduleId, bindingId }
                    )}
                  </li>
                ))}
              </ul>
              {replaceConflict ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || previewStale}
                  onClick={() => onReplace(replaceConflict)}
                >
                  {translate(
                    'auto.components.settings.LocalModulesPane.replaceConflict',
                    'Use as replacement'
                  )}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {translate(
                    'auto.components.settings.LocalModulesPane.resolveConflicts',
                    'Narrow the selection or detach the bindings that already own these modules.'
                  )}
                </p>
              )}
            </div>
          )}
          <LocalModuleDiagnostics diagnostics={preview.diagnostics} />
          {previewStale && (
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.LocalModulesPane.previewStale',
                'The graph changed. Preview the selection again.'
              )}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.LocalModulesPane.approvalHelp',
              'Only the desktop host can approve this source. Future edits to approved files can run trusted app code with access to your data.'
            )}
          </p>
          <Button
            size="sm"
            disabled={!canAttach}
            onClick={() =>
              void onCommand({
                action: 'attach',
                root: preview.root,
                selection: preview.selection,
                ...(replaceId ? { replaceId, expectedRevision: reviewed.revision } : {})
              })
            }
          >
            {translate(
              'auto.components.settings.LocalModulesPane.requestApproval',
              'Request approval'
            )}
          </Button>
        </section>
      )}
    </div>
  )
}
