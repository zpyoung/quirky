import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import type { SetupScriptImportCandidate } from '../../../../shared/setup-script-imports'

export function SetupScriptImportReview({
  candidate,
  onClose,
  onSave
}: {
  candidate: SetupScriptImportCandidate
  onClose: () => void
  onSave: () => void
}): React.JSX.Element {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent surface="security" scrollable className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {translate('sidebar.setupImport.review', 'Review setup script')}
          </DialogTitle>
          <DialogDescription>{candidate.files.join(', ')}</DialogDescription>
        </DialogHeader>
        <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border bg-code-background p-3 font-mono text-xs scrollbar-editor">
          {candidate.setup}
        </pre>
        {candidate.archive ? (
          <section className="space-y-2">
            <h3 className="text-sm font-medium">
              {translate(
                'auto.components.settings.RepositoryHooksSection.9a100323ff',
                'Archive Script'
              )}
            </h3>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border bg-code-background p-3 font-mono text-xs scrollbar-editor">
              {candidate.archive}
            </pre>
          </section>
        ) : null}
        {candidate.unsupportedFields?.length ? (
          <p className="text-xs text-muted-foreground">
            {translate('sidebar.setupImport.skipped', 'Not imported: {{fields}}', {
              fields: candidate.unsupportedFields.join(', ')
            })}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {translate('sidebar.setupImport.cancel', 'Cancel')}
          </Button>
          <Button onClick={onSave}>{translate('sidebar.setupImport.save', 'Save scripts')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
