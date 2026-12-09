import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emitBrowserCookieImportToast } from '@/lib/browser-cookie-import-toast'
import { useAppStore } from '@/store'
import { clientHostCookieImportTarget } from '@/store/slices/browser/browser-page-cookie-import-route'
import type {
  BrowserDataImportBrowser,
  BrowserDataImportCategories,
  BrowserHistoryImportResult
} from '../../../../shared/browser-data-import'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '../ui/dialog'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

const NONE = { history: false, cookies: false }

type Picker = {
  browsers: BrowserDataImportBrowser[]
  family: string
  directory: string
  selection: BrowserDataImportCategories
}

function selectionFor(
  browsers: BrowserDataImportBrowser[],
  family: string,
  directory?: string
): Picker {
  const profiles = browsers.find((browser) => browser.family === family)?.profiles ?? []
  const profile =
    directory === undefined
      ? profiles[0]
      : profiles.find((candidate) => candidate.directory === directory)
  return { browsers, family, directory: profile?.directory ?? '', selection: NONE }
}

function historyError(
  reason: Extract<BrowserHistoryImportResult, { ok: false }>['reason']
): string {
  switch (reason) {
    case 'encryption':
      return translate(
        'browser.dataImport.historyEncryption',
        'Unlock your keychain before importing history.'
      )
    case 'missing':
      return translate(
        'browser.dataImport.historyMissing',
        'No history was found for this browser profile.'
      )
    case 'locked':
      return translate(
        'browser.dataImport.historyLocked',
        'Close the source browser completely, then try again.'
      )
    case 'permission-denied':
      return translate(
        'browser.dataImport.historyPermission',
        'Allow Full Disk Access for Quirky in macOS System Settings, then try again.'
      )
    case 'error':
      return translate('browser.dataImport.historyError', 'Could not import browsing history.')
  }
}

export function BrowserDataImportDialog({
  hostId,
  hostLabel,
  profileId,
  profileLabel
}: {
  hostId: ExecutionHostId
  hostLabel: string
  profileId: string
  profileLabel: string
}): React.JSX.Element {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const discovery = useRef(0)
  const host = parseExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : undefined

  const handleOpen = async (next: boolean): Promise<void> => {
    if (importing) {
      return
    }
    setOpen(next)
    const request = ++discovery.current
    if (!next) {
      return
    }
    setLoading(true)
    setPicker(null)
    setMessage(null)
    try {
      // Only probe other browsers after the user asks to import.
      const sources = await window.api.browser.sessionDetectBrowserDataSources(environmentId)
      if (request !== discovery.current) {
        return
      }
      if (sources === null) {
        setMessage(
          translate(
            'browser.dataImport.serverOnly',
            'Choose This computer to import history or cookies from this device. To import cookies on the server, use Import Cookies on its profile.'
          )
        )
      } else if (sources.length === 0) {
        setMessage(
          translate(
            'browser.dataImport.noSources',
            'No browser profiles with history or cookies were found on this computer.'
          )
        )
      } else {
        setPicker(selectionFor(sources, sources[0].family))
      }
    } catch {
      if (request === discovery.current) {
        setMessage(
          translate(
            'browser.dataImport.discoveryError',
            'Could not read browser profiles on this computer.'
          )
        )
      }
    } finally {
      if (request === discovery.current) {
        setLoading(false)
      }
    }
  }

  const submit = async (): Promise<void> => {
    if (
      !picker?.directory ||
      importing ||
      (!picker.selection.cookies && !picker.selection.history)
    ) {
      return
    }
    setImporting(true)
    const state = useAppStore.getState()
    const destination = environmentId
      ? clientHostCookieImportTarget(state, environmentId, profileId, undefined)
      : { profileId, ...(host?.kind === 'ssh' ? { sshTargetId: host.targetId } : {}) }
    try {
      const result = await window.api.browser.sessionImportBrowserData({
        browserFamily: picker.family,
        browserProfile: picker.directory,
        categories: picker.selection,
        destination
      })
      if (!result?.ok) {
        toast.error(
          result?.reason ?? translate('browser.dataImport.error', 'Could not import browser data.')
        )
        return
      }
      if (result.history?.ok) {
        const imported = state.mergeImportedBrowserHistory(result.history.entries)
        toast.success(
          translate(
            'browser.dataImport.historyImported',
            'New or updated history entries: {{imported}}.',
            { imported }
          ),
          {
            description:
              result.history.skippedCount > 0
                ? translate('browser.dataImport.historySkipped', 'Entries skipped: {{skipped}}.', {
                    skipped: result.history.skippedCount
                  })
                : undefined
          }
        )
      } else if (result.history) {
        toast.error(historyError(result.history.reason))
      }
      if (result.cookies?.ok) {
        const summary = result.cookies.summary
        emitBrowserCookieImportToast(
          summary,
          translate(
            'browser.dataImport.cookiesImported',
            'Cookies imported into {{profile}}: {{imported}}.',
            {
              profile: profileLabel,
              imported: summary.importedCookies
            }
          ),
          {
            executionHostId: hostId,
            executionHostLabel: hostLabel,
            executionMachine: 'client',
            executionRemoteEnvironment: host?.kind !== 'local'
          }
        )
        if (!environmentId) {
          state.recordFeatureInteraction?.('cookie-import')
        }
        void state.fetchBrowserSessionProfiles(hostId).catch(() => {})
      } else if (result.cookies) {
        toast.error(result.cookies.reason)
      }
      setOpen(false)
    } catch {
      toast.error(translate('browser.dataImport.error', 'Could not import browser data.'))
    } finally {
      setImporting(false)
    }
  }

  const browser = picker?.browsers.find((item) => item.family === picker.family)
  const available = browser?.profiles.find(
    (profile) => profile.directory === picker?.directory
  )?.categories
  const categories = [
    ['history', translate('browser.dataImport.history', 'Browsing history')],
    ['cookies', translate('browser.dataImport.cookies', 'Cookies')]
  ] as const

  return (
    <Dialog open={open} onOpenChange={(next) => void handleOpen(next)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="xs">
          {translate('browser.dataImport.open', 'Import Browser Data…')}
        </Button>
      </DialogTrigger>
      <DialogContent scrollable showCloseButton={!importing} surface="security">
        <DialogHeader>
          <DialogTitle>{translate('browser.dataImport.title', 'Import Browser Data')}</DialogTitle>
          <DialogDescription>
            {translate(
              'browser.dataImport.description',
              'Import from a browser on this computer. Cookies go into {{profile}} on {{host}}. History is shared across Quirky browser profiles on this computer.',
              { profile: profileLabel, host: hostLabel }
            )}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {translate('browser.dataImport.loading', 'Looking for browsers…')}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="text-sm text-muted-foreground">
            {message}
          </p>
        ) : null}
        {picker && browser ? (
          <fieldset disabled={importing} className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-browser`}>
                {translate('browser.dataImport.browser', 'Source browser')}
              </Label>
              <Select
                value={picker.family}
                onValueChange={(family) => setPicker(selectionFor(picker.browsers, family))}
                disabled={importing}
              >
                <SelectTrigger id={`${id}-browser`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {picker.browsers.map((item) => (
                    <SelectItem key={item.family} value={item.family}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-profile`}>
                {translate('browser.dataImport.profile', 'Source profile')}
              </Label>
              <Select
                value={picker.directory}
                onValueChange={(directory) =>
                  setPicker(selectionFor(picker.browsers, picker.family, directory))
                }
                disabled={importing}
              >
                <SelectTrigger id={`${id}-profile`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {browser.profiles.map((profile) => (
                    <SelectItem key={profile.directory} value={profile.directory}>
                      {profile.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {categories.map(([category, label]) => (
              <div className="flex items-center gap-2" key={category}>
                <Checkbox
                  id={`${id}-${category}`}
                  checked={picker.selection[category]}
                  disabled={!available?.[category] || importing}
                  onCheckedChange={(checked) =>
                    setPicker({
                      ...picker,
                      selection: { ...picker.selection, [category]: checked === true }
                    })
                  }
                />
                <Label htmlFor={`${id}-${category}`}>{label}</Label>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              {translate(
                'browser.dataImport.limit',
                'Imports up to 1,000 entries per type. Matching cookies in the destination profile may be replaced.'
              )}
            </p>
          </fieldset>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={importing}>
              {translate('browser.dataImport.cancel', 'Cancel')}
            </Button>
          </DialogClose>
          <Button
            disabled={
              loading ||
              importing ||
              !picker ||
              (!picker.selection.history && !picker.selection.cookies)
            }
            onClick={() => void submit()}
          >
            {importing
              ? translate('browser.dataImport.importing', 'Importing…')
              : translate('browser.dataImport.submit', 'Import')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
