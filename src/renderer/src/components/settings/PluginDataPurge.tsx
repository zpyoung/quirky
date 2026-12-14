import { useState } from 'react'
import { toast } from 'sonner'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '../ui/dialog'

export function PluginDataPurge({ plugin }: { plugin: PluginHostListEntry }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const { revision, pluginKey, consentFingerprint: fingerprint } = plugin
  const manage = window.api.plugins.manage
  if (
    !manage ||
    !revision ||
    !fingerprint ||
    plugin.status !== 'disabled' ||
    plugin.pluginApi !== 2
  ) {
    return null
  }
  const title = translate('auto.components.settings.PluginWorkflows.purge', 'Delete plugin data')
  const scope =
    plugin.projectScopes?.join(', ') ??
    plugin.projectId ??
    translate('auto.components.settings.PluginWorkflows.profile', 'this profile')
  const remove = async () => {
    setBusy(true)
    try {
      await manage({
        action: 'purge',
        pluginKey,
        expectedGeneration: null,
        confirm: true,
        fingerprint,
        revision
      })
      toast.success(
        translate('auto.components.settings.PluginWorkflows.purged', 'Plugin data deleted')
      )
      setOpen(false)
    } catch {
      toast.error(
        translate(
          'auto.components.settings.PluginWorkflows.purgeFailed',
          'Could not delete plugin data. Refresh and check that the plugin is disabled.'
        )
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {title} · {pluginKey}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'auto.components.settings.PluginWorkflows.purgeBody',
              'Delete this plugin’s preferences, records, jobs and drafts for {{scope}}? This cannot be undone. Run history and receipts that prevent duplicate actions are kept.',
              { scope }
            )}
          </DialogDescription>
        </DialogHeader>
        <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
          {translate('auto.components.settings.PluginWorkflows.purgeConfirm', 'Delete permanently')}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
