import { translate } from '@/i18n/i18n'
import type { BrowserExtensionApproval } from '../../../../shared/browser-extensions'
import { Button } from '../ui/button'
import { BrowserExtensionAccessReview } from './BrowserExtensionAccessReview'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import type { BrowserExtensionImportReview } from './browser-extension-import-review'

type Props = {
  approval: BrowserExtensionApproval | null
  profileLabel: string
  onCancel: () => void
  onApprove: () => void
}

export function BrowserExtensionApprovalDialog({
  approval,
  profileLabel,
  onCancel,
  onApprove
}: Props): React.JSX.Element {
  return (
    <Dialog open={approval !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent surface="security" scrollable className="sm:max-w-lg">
        {approval ? (
          <BrowserExtensionApprovalContent
            approval={approval}
            profileLabel={profileLabel}
            onCancel={onCancel}
            onApprove={onApprove}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function BrowserExtensionApprovalContent({
  approval,
  profileLabel,
  progress,
  onCancel,
  onApprove,
  onStop
}: Omit<Props, 'approval'> & {
  approval: BrowserExtensionApproval
  progress?: Pick<BrowserExtensionImportReview, 'index' | 'total'>
  onStop?: () => void
}): React.JSX.Element {
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {approval.previousVersion
            ? translate('settings.browser.extensions.updateTitle', 'Update browser extension?')
            : translate('settings.browser.extensions.installTitle', 'Install browser extension?')}
        </DialogTitle>
        <DialogDescription>
          {translate(
            'settings.browser.extensions.installDescription',
            'This extension can run in the {{profile}} browser profile. Only install extensions you trust.',
            { profile: profileLabel }
          )}
        </DialogDescription>
      </DialogHeader>
      {progress ? (
        <p className="text-xs text-muted-foreground" role="status">
          {translate(
            'browser.dataImport.extensionProgress',
            'Extension {{index}} of {{total}}',
            progress
          )}
        </p>
      ) : null}
      <p className="break-words text-sm font-medium">
        {approval.name}{' '}
        {approval.previousVersion
          ? translate('settings.browser.extensions.updateVersion', '({{previous}} → {{next}})', {
              previous: approval.previousVersion,
              next: approval.version
            })
          : `(${approval.version})`}
      </p>
      <p className="break-all font-mono text-xs text-muted-foreground">{approval.id}</p>
      <BrowserExtensionAccessReview access={approval} addedAccess={approval.addedAccess} />
      <DialogFooter>
        {onStop ? (
          <Button variant="ghost" onClick={onStop}>
            {translate('browser.dataImport.stopExtensions', 'Stop importing extensions')}
          </Button>
        ) : null}
        <Button variant="ghost" autoFocus onClick={onCancel}>
          {progress
            ? translate('browser.dataImport.skipExtension', 'Skip extension')
            : translate('settings.browser.extensions.cancel', 'Cancel')}
        </Button>
        <Button onClick={onApprove}>
          {approval.previousVersion
            ? translate('settings.browser.extensions.update', 'Update')
            : translate('settings.browser.extensions.install', 'Install')}
        </Button>
      </DialogFooter>
    </>
  )
}
