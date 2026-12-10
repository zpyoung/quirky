import { translate } from '@/i18n/i18n'
import type { BrowserExtensionApproval } from '../../../../shared/browser-extensions'
import { Button } from '../ui/button'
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
                {translate(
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
              {approval.name} ({approval.version})
            </p>
            <p className="break-all font-mono text-xs text-muted-foreground">{approval.id}</p>
            {approval.hostPermissions.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  {translate('settings.browser.extensions.siteAccess', 'Requested site access')}
                </p>
                <ul className="space-y-1 break-all pl-4 font-mono text-xs text-muted-foreground">
                  {approval.hostPermissions.map((site) => (
                    <li key={site} className="list-disc">
                      {site}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {approval.permissions.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  {translate(
                    'settings.browser.extensions.apiAccess',
                    'Requested browser permissions'
                  )}
                </p>
                <p className="break-words font-mono text-xs text-muted-foreground">
                  {approval.permissions.join(', ')}
                </p>
              </div>
            ) : null}
            <DialogFooter>
              <Button variant="ghost" autoFocus onClick={onCancel}>
                {translate('settings.browser.extensions.cancel', 'Cancel')}
              </Button>
              <Button onClick={onApprove}>
                {translate('settings.browser.extensions.install', 'Install')}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
