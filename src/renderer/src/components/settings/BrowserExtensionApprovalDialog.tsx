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
          {translate('settings.browser.extensions.installTitle', 'Install browser extension?')}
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
        {approval.name} ({approval.version})
      </p>
      <p className="break-all font-mono text-xs text-muted-foreground">{approval.id}</p>
      <ExtensionAccess
        label={translate('settings.browser.extensions.siteAccess', 'Requested site access')}
        values={approval.hostPermissions}
      />
      <ExtensionAccess
        label={translate('settings.browser.extensions.apiAccess', 'Requested browser permissions')}
        values={approval.permissions}
      />
      <ExtensionAccess
        label={translate('settings.browser.extensions.optionalSiteAccess', 'Optional site access')}
        values={approval.optionalHostPermissions}
      />
      <ExtensionAccess
        label={translate(
          'settings.browser.extensions.optionalApiAccess',
          'Optional browser permissions'
        )}
        values={approval.optionalPermissions}
      />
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
          {translate('settings.browser.extensions.install', 'Install')}
        </Button>
      </DialogFooter>
    </>
  )
}

function ExtensionAccess({
  label,
  values
}: {
  label: string
  values?: string[]
}): React.JSX.Element | null {
  if (!values?.length) {
    return null
  }
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{label}</p>
      <ul className="space-y-1 break-all pl-4 font-mono text-xs text-muted-foreground">
        {values.map((value) => (
          <li key={value} className="list-disc">
            {value}
          </li>
        ))}
      </ul>
    </div>
  )
}
