import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import {
  parseChromeWebStoreExtensionId,
  type BrowserExtensionApproval,
  type BrowserExtensionEntry,
  type BrowserExtensionReply,
  type BrowserExtensionRequest
} from '../../../../shared/browser-extensions'
import type { BrowserSessionProfile } from '../../../../shared/browser-workspace-types'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { BrowserExtensionApprovalDialog } from './BrowserExtensionApprovalDialog'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSubsectionHeader } from './SettingsFormControls'
import { getBrowserExtensionsSearchEntry } from './browser-extensions-search'

type Props = {
  profiles: BrowserSessionProfile[]
  request: (input: BrowserExtensionRequest) => Promise<BrowserExtensionReply>
  importRevision: number
}

export function BrowserExtensionsSetting({
  profiles,
  request,
  importRevision
}: Props): React.JSX.Element {
  const [profileId, setProfileId] = useState('default')
  const profile = profiles.find(({ id }) => id === profileId) ?? profiles[0]
  const selectedProfileId = profile?.id
  const [data, setData] = useState<{ profileId: string; entries: BrowserExtensionEntry[] } | null>(
    null
  )
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<'checking' | 'upToDate' | null>(null)
  const [approval, setApproval] = useState<BrowserExtensionApproval | null>(null)
  const [removal, setRemoval] = useState<BrowserExtensionEntry | null>(null)
  const searchEntry = getBrowserExtensionsSearchEntry()
  const entries = data && data.profileId === selectedProfileId ? data.entries : null

  useEffect(() => {
    if (!selectedProfileId) {
      return
    }
    let current = true
    const fail = (): void => {
      if (current) {
        setError(
          translate(
            'settings.browser.extensions.listFailed',
            'Could not read the installed extensions.'
          )
        )
      }
    }
    void request({ kind: 'list', profileId: selectedProfileId }).then((reply) => {
      if (!reply.ok || !('entries' in reply)) {
        fail()
      } else if (current) {
        setData({ profileId: selectedProfileId, entries: reply.entries })
      }
    }, fail)
    return () => {
      current = false
    }
  }, [request, selectedProfileId, importRevision])

  const approvalToken = approval?.token
  useEffect(() => {
    if (!approvalToken) {
      return
    }
    return () => {
      void request({ kind: 'cancelInstall', token: approvalToken }).catch(() => {})
    }
  }, [approvalToken, request])

  async function run(operation: BrowserExtensionRequest): Promise<void> {
    if (!selectedProfileId) {
      return
    }
    setBusy(true)
    setError(null)
    setNotice(
      operation.kind === 'prepareInstall' || operation.kind === 'prepareUpdate' ? 'checking' : null
    )
    try {
      const reply = await request(operation)
      setNotice(reply.ok && 'upToDate' in reply ? 'upToDate' : null)
      if (!reply.ok) {
        throw new Error('Browser extension request failed')
      }
      if ('approval' in reply) {
        setApproval(reply.approval)
      } else if ('entries' in reply) {
        setData({ profileId: selectedProfileId, entries: reply.entries })
        if (operation.kind === 'approveInstall') {
          setLink('')
        }
      }
    } catch {
      setNotice(null)
      setError(
        translate(
          'settings.browser.extensions.changeFailed',
          'Could not complete the extension request. Check the Web Store link or try again.'
        )
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <SearchableSetting {...searchEntry} id={searchEntry.targetSectionId}>
      <SettingsSubsectionHeader title={searchEntry.title} description={searchEntry.description} />
      {profile ? (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="browser-extensions-profile">
              {translate('settings.browser.extensions.profile', 'Browser profile')}
            </Label>
            <Select
              value={profile.id}
              disabled={busy || approval !== null || removal !== null}
              onValueChange={(value) => {
                setProfileId(value)
                setError(null)
              }}
            >
              <SelectTrigger id="browser-extensions-profile">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {profiles.map(({ id, label }) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <form
            className="space-y-1"
            onSubmit={(event) => {
              event.preventDefault()
              const id = parseChromeWebStoreExtensionId(link)
              if (!id) {
                setError(
                  translate(
                    'settings.browser.extensions.invalidLink',
                    'Enter a Chrome Web Store extension link or ID.'
                  )
                )
                return
              }
              void run({ kind: 'prepareInstall', profileId: profile.id, id })
            }}
          >
            <Label htmlFor="browser-extension-store-link">
              {translate('settings.browser.extensions.storeLink', 'Chrome Web Store link or ID')}
            </Label>
            <div className="flex gap-2">
              <Input
                id="browser-extension-store-link"
                value={link}
                onChange={(event) => setLink(event.target.value)}
                disabled={busy}
                spellCheck={false}
              />
              <Button type="submit" disabled={busy || !entries || !link.trim()}>
                {translate('settings.browser.extensions.review', 'Review extension')}
              </Button>
            </div>
          </form>
          {notice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {notice === 'checking'
                ? translate('settings.browser.extensions.checking', 'Checking Chrome Web Store…')
                : translate('settings.browser.extensions.upToDate', 'The extension is up to date.')}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {entries?.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'settings.browser.extensions.empty',
                'No extensions installed in this profile.'
              )}
            </p>
          ) : null}
          {entries?.length ? (
            <ul className="divide-y divide-border">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <p className="break-words text-sm">{entry.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {entry.loadFailed
                        ? translate('settings.browser.extensions.loadFailed', 'Could not start')
                        : entry.version}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run({ kind: 'prepareUpdate', profileId: profile.id, id: entry.id })
                      }
                    >
                      {translate('settings.browser.extensions.checkUpdate', 'Check for update')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run({
                          kind: 'setEnabled',
                          profileId: profile.id,
                          id: entry.id,
                          enabled: entry.loadFailed || !entry.enabled
                        })
                      }
                    >
                      {entry.loadFailed
                        ? translate('settings.browser.extensions.retry', 'Retry')
                        : entry.enabled
                          ? translate('settings.browser.extensions.disable', 'Disable')
                          : translate('settings.browser.extensions.enable', 'Enable')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setRemoval(entry)}
                    >
                      {translate('settings.browser.extensions.remove', 'Remove')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          <BrowserExtensionApprovalDialog
            approval={approval}
            profileLabel={profile.label}
            onCancel={() => setApproval(null)}
            onApprove={() => {
              if (approval) {
                void run({ kind: 'approveInstall', token: approval.token })
                setApproval(null)
              }
            }}
          />
          <Dialog open={removal !== null} onOpenChange={(open) => !open && setRemoval(null)}>
            <DialogContent surface="security">
              <DialogHeader>
                <DialogTitle>
                  {translate(
                    'settings.browser.extensions.removeTitle',
                    'Remove browser extension?'
                  )}
                </DialogTitle>
                <DialogDescription>
                  {translate(
                    'settings.browser.extensions.removeDescription',
                    'Remove {{name}} from the {{profile}} browser profile.',
                    { name: removal?.name ?? '', profile: profile.label }
                  )}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="ghost" autoFocus onClick={() => setRemoval(null)}>
                  {translate('settings.browser.extensions.cancel', 'Cancel')}
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (removal) {
                      void run({ kind: 'remove', profileId: profile.id, id: removal.id })
                      setRemoval(null)
                    }
                  }}
                >
                  {translate('settings.browser.extensions.remove', 'Remove')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
