import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { BrowserExtensionApprovalDialog } from '@/components/settings/BrowserExtensionApprovalDialog'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  type BrowserExtensionApproval,
  type BrowserExtensionReply,
  type BrowserExtensionRequest
} from '../../../../../shared/browser-extensions'

type Props = {
  browserPageId: string
  request: (input: BrowserExtensionRequest) => Promise<BrowserExtensionReply>
}

export function BrowserWebStoreInstallButton({ browserPageId, request }: Props): React.JSX.Element {
  const [approval, setApproval] = useState<
    (BrowserExtensionApproval & { profileLabel: string }) | null
  >(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<'error' | 'installed' | null>(null)
  const addLabel = translate('settings.browser.extensions.storeAdd', 'Add to Quirky')
  const approvalToken = approval?.token
  useEffect(() => {
    if (!approvalToken) {
      return
    }
    return () => {
      void request({ kind: 'cancelInstall', token: approvalToken }).catch(() => {})
    }
  }, [approvalToken, request])

  async function install(input: BrowserExtensionRequest): Promise<void> {
    setBusy(true)
    setStatus(null)
    try {
      const reply = await request(input)
      if (!reply.ok) {
        setStatus('error')
      } else if ('approval' in reply && reply.approval.profileLabel) {
        setApproval({ ...reply.approval, profileLabel: reply.approval.profileLabel })
      } else if (input.kind === 'approveInstall') {
        setStatus('installed')
      }
    } catch {
      setStatus('error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            className="size-7 shrink-0"
            aria-label={addLabel}
            disabled={busy || status === 'installed'}
            onClick={() => void install({ kind: 'preparePageInstall', browserPageId })}
          >
            <Plus className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{addLabel}</TooltipContent>
      </Tooltip>
      {status ? (
        <span
          role="status"
          className={
            status === 'error' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
          }
        >
          {status === 'error'
            ? translate('settings.browser.extensions.storeError', 'Could not install extension')
            : translate('settings.browser.extensions.storeInstalled', 'Extension installed')}
        </span>
      ) : null}
      <BrowserExtensionApprovalDialog
        approval={approval}
        profileLabel={approval?.profileLabel ?? ''}
        onCancel={() => setApproval(null)}
        onApprove={() => {
          if (approval) {
            void install({ kind: 'approveInstall', token: approval.token })
            setApproval(null)
          }
        }}
      />
    </>
  )
}
