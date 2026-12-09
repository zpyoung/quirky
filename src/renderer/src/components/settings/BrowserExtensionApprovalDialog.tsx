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
          <>
            <DialogHeader>
              <DialogTitle>
                {approval.previousVersion
                  ? translate(
                      'settings.browser.extensions.updateTitle',
                      'Update browser extension?'
                    )
                  : translate(
                      'settings.browser.extensions.installTitle',
                      'Install browser extension?'
                    )}
              </DialogTitle>
              <DialogDescription>
                {translate(
                  'settings.browser.extensions.installDescription',
                  'This extension can run in the {{profile}} browser profile. Only install extensions you trust.',
                  { profile: profileLabel }
                )}
              </DialogDescription>
            </DialogHeader>
            <p className="break-words text-sm font-medium">
              {approval.name}{' '}
              {approval.previousVersion
                ? translate(
                    'settings.browser.extensions.updateVersion',
                    '({{previous}} → {{next}})',
                    {
                      previous: approval.previousVersion,
                      next: approval.version
                    }
                  )
                : `(${approval.version})`}
            </p>
            <p className="break-all font-mono text-xs text-muted-foreground">{approval.id}</p>
            <BrowserExtensionAccessReview access={approval} />
            <DialogFooter>
              <Button variant="ghost" autoFocus onClick={onCancel}>
                {translate('settings.browser.extensions.cancel', 'Cancel')}
              </Button>
              <Button onClick={onApprove}>
                {approval.previousVersion
                  ? translate('settings.browser.extensions.update', 'Update')
                  : translate('settings.browser.extensions.install', 'Install')}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
