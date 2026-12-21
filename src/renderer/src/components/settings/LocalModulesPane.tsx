import { useEffect, useId, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import type {
  LocalModuleBindingStatus,
  LocalModuleCommand,
  LocalModuleStatus,
  LocalModulesApi
} from '../../../../shared/local-modules/control'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { SettingsBadge } from './SettingsFormControls'
import {
  LocalModuleBindingRow,
  LocalModulePaths,
  LocalModuleWindows
} from './LocalModuleBindingRow'
import {
  LocalModuleSelection,
  type LocalModuleDraft,
  type ReviewedSelection
} from './LocalModuleSelection'
import { getLocalModulesSearchEntry } from './developer-permissions-search'

type ChangeCommand = Exclude<LocalModuleCommand, { action: 'status' }>
type PendingAction = ChangeCommand['action'] | 'browse'
type Confirmation = { action: 'reset' } | { action: 'detach'; id: string; blockers: string[] }

const EMPTY_DRAFT: LocalModuleDraft = { root: '', selection: '' }
const PROBLEM_CLASS = 'text-xs break-words whitespace-pre-wrap text-destructive select-text'

function errorMessage(cause: unknown): string {
  return (
    readIpcErrorDetail(cause) ??
    translate(
      'auto.components.settings.LocalModulesPane.noErrorDetails',
      'The host returned no error details.'
    )
  )
}

function pendingLabel(action: PendingAction): string {
  switch (action) {
    case 'mode':
      return translate(
        'auto.components.settings.LocalModulesPane.pendingMode',
        'Waiting for the desktop host to switch renderers…'
      )
    case 'preview':
      return translate(
        'auto.components.settings.LocalModulesPane.pendingPreview',
        'Checking the selection…'
      )
    case 'attach':
      return translate(
        'auto.components.settings.LocalModulesPane.pendingAttach',
        'Waiting for host approval or a build result…'
      )
    case 'browse':
      return translate(
        'auto.components.settings.LocalModulesPane.pendingBrowse',
        'Waiting for a source folder…'
      )
    default:
      return translate(
        'auto.components.settings.LocalModulesPane.pendingChange',
        'Waiting for the desktop host…'
      )
  }
}

export function LocalModulesPane({
  command,
  pickFolder,
  highlighted = false
}: {
  command: LocalModulesApi['command']
  pickFolder: () => Promise<string | null>
  highlighted?: boolean
}): React.JSX.Element {
  const headingId = useId()
  const rootInput = useRef<HTMLInputElement>(null)
  const confirmationTrigger = useRef<HTMLElement | null>(null)
  const [status, setStatus] = useState<LocalModuleStatus | null>(null)
  const [readProblem, setReadProblem] = useState<{ message: string; stale: boolean } | null>(null)
  const [commandError, setCommandError] = useState<string | null>(null)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [replaceId, setReplaceId] = useState<string | null>(null)
  const [reviewed, setReviewed] = useState<ReviewedSelection | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [visiblePending, setVisiblePending] = useState<PendingAction | null>(null)
  const mounted = useRef(false)
  const changing = useRef(false)
  const readVersion = useRef(0)

  useEffect(() => {
    mounted.current = true
    let disposed = false
    let reading = false
    const refresh = async (): Promise<void> => {
      if (disposed || reading || changing.current) {
        return
      }
      reading = true
      const version = readVersion.current
      try {
        const result = await command({ action: 'status' })
        if (!disposed && readVersion.current === version) {
          setStatus(result.status)
          setReadProblem(
            result.status.error ? { message: result.status.error, stale: false } : null
          )
        }
      } catch (cause) {
        if (!disposed && readVersion.current === version) {
          setReadProblem({
            message: translate(
              'auto.components.settings.LocalModulesPane.readFailed',
              'Could not refresh local modules: {{reason}}',
              { reason: errorMessage(cause) }
            ),
            stale: true
          })
        }
      } finally {
        reading = false
      }
    }
    // Snapshot events do not cover CLI refusals, build errors or window acknowledgements.
    const update = (): void => {
      void refresh()
    }
    update()
    const timer = window.setInterval(update, 1000)
    window.addEventListener('focus', update)
    return () => {
      disposed = true
      mounted.current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [command])

  useEffect(() => {
    if (pending === null) {
      return
    }
    const timer = window.setTimeout(() => setVisiblePending(pending), 1000)
    return () => window.clearTimeout(timer)
  }, [pending])

  function begin(action: PendingAction): boolean {
    if (changing.current) {
      return false
    }
    changing.current = true
    readVersion.current += 1
    setCommandError(null)
    setPending(action)
    return true
  }

  function finish(): void {
    changing.current = false
    if (mounted.current) {
      setVisiblePending(null)
      setPending(null)
    }
  }

  async function execute(request: ChangeCommand): Promise<void> {
    if (!begin(request.action)) {
      return
    }
    if (request.action === 'preview') {
      setReviewed(null)
    }
    const initiator =
      request.action === 'detach' && !request.cascade ? document.activeElement : null
    try {
      const result = await command(request)
      if (!mounted.current) {
        return
      }
      setStatus(result.status)
      setReadProblem(null)
      setCommandError(result.status.error ?? null)
      if (request.action === 'preview' && result.preview && !result.status.error) {
        setReviewed({ details: result.preview, revision: result.status.revision })
      }
      if (request.action === 'detach' && result.blockers?.length) {
        if (initiator instanceof HTMLElement) {
          confirmationTrigger.current = initiator
        }
        setConfirmation({ action: 'detach', id: request.id, blockers: result.blockers })
      } else if (
        (request.action === 'detach' || request.action === 'reset') &&
        !result.status.error
      ) {
        setConfirmation(null)
      }
      if (
        (request.action === 'attach' && (!result.status.error || result.bindingId !== undefined)) ||
        (request.action === 'reset' && !result.status.error)
      ) {
        setDraft(EMPTY_DRAFT)
        setReplaceId(null)
        setReviewed(null)
      }
    } catch (cause) {
      if (mounted.current) {
        setCommandError(
          translate(
            'auto.components.settings.LocalModulesPane.requestFailed',
            'The local modules request failed: {{reason}}',
            { reason: errorMessage(cause) }
          )
        )
      }
    } finally {
      finish()
    }
  }

  function applyStatus(next: LocalModuleStatus): void {
    readVersion.current += 1
    setStatus(next)
    setReadProblem(null)
  }

  function changeDraft(next: LocalModuleDraft): void {
    setDraft(next)
    setReviewed(null)
    setCommandError(null)
  }

  async function browse(): Promise<void> {
    if (!begin('browse')) {
      return
    }
    try {
      const root = await pickFolder()
      if (mounted.current && root) {
        changeDraft({ ...draft, root })
      }
    } catch (cause) {
      if (mounted.current) {
        setCommandError(
          translate(
            'auto.components.settings.LocalModulesPane.browseFailed',
            'Could not choose a source folder: {{reason}}',
            { reason: errorMessage(cause) }
          )
        )
      }
    } finally {
      finish()
    }
  }

  function replace(binding: LocalModuleBindingStatus, keepDraft: boolean): void {
    setReplaceId(binding.id)
    changeDraft(keepDraft ? draft : { root: binding.root, selection: binding.selection })
    rootInput.current?.focus()
  }

  const busy = pending !== null
  const locked = busy || !!readProblem?.stale
  const recoveryRenderer = status?.enabled === false && '__quirkyLocalModules' in window
  const problem = readProblem?.stale ? readProblem.message : (commandError ?? readProblem?.message)
  const copy = getLocalModulesSearchEntry()

  return (
    <section
      aria-labelledby={headingId}
      data-settings-section={copy.targetSectionId}
      data-highlighted={highlighted ? 'true' : undefined}
      className="space-y-4 rounded-lg border border-border/60 px-4 py-3 transition-[background-color,box-shadow] duration-500 data-[highlighted=true]:bg-accent data-[highlighted=true]:ring-2 data-[highlighted=true]:ring-inset data-[highlighted=true]:ring-ring/50 motion-reduce:transition-none"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={headingId} className="text-sm font-semibold">
              {copy.title}
            </h3>
            {status && (
              <SettingsBadge tone="muted">
                {status.enabled
                  ? translate('auto.components.settings.LocalModulesPane.enabled', 'Enabled')
                  : status.available
                    ? translate('auto.components.settings.LocalModulesPane.disabled', 'Disabled')
                    : translate(
                        'auto.components.settings.LocalModulesPane.unavailable',
                        'Unavailable'
                      )}
              </SettingsBadge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{copy.description}</p>
        </div>
        {status && (status.available || status.enabled || recoveryRenderer) && (
          <Button
            size="sm"
            variant={status.enabled ? 'outline' : 'default'}
            disabled={locked}
            onClick={() =>
              void execute({ action: 'mode', enabled: !status.enabled && !recoveryRenderer })
            }
          >
            {recoveryRenderer
              ? translate(
                  'auto.components.settings.LocalModulesPane.useInstalledRenderer',
                  'Switch to installed renderer'
                )
              : status.enabled
                ? translate(
                    'auto.components.settings.LocalModulesPane.disableMode',
                    'Disable local development'
                  )
                : translate(
                    'auto.components.settings.LocalModulesPane.enableMode',
                    'Enable local development'
                  )}
          </Button>
        )}
      </div>
      {status && (
        <>
          <p className="text-xs text-muted-foreground">
            {recoveryRenderer
              ? translate(
                  'auto.components.settings.LocalModulesPane.recoveryHelp',
                  'Local development is off, but this window still uses its local development renderer. The host checks for unsaved work before switching back.'
                )
              : !status.available
                ? translate(
                    'auto.components.settings.LocalModulesPane.unavailableHelp',
                    'This build does not include the local development renderer.'
                  )
                : status.enabled
                  ? translate(
                      'auto.components.settings.LocalModulesPane.disableHelp',
                      'Disabling local development clears source bindings and reloads desktop windows. The host checks for unsaved work first.'
                    )
                  : translate(
                      'auto.components.settings.LocalModulesPane.modeHelp',
                      'Enabling local development reloads desktop windows. The host checks for unsaved work first.'
                    )}
          </p>
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <div className="flex min-w-0 gap-1">
              <dt>
                {translate('auto.components.settings.LocalModulesPane.instance', 'Instance:')}
              </dt>
              <dd className="break-all">
                <code className="select-text">{status.instance}</code>
              </dd>
            </div>
            <div className="flex gap-1 tabular-nums">
              <dt>
                {translate(
                  'auto.components.settings.LocalModulesPane.graphRevision',
                  'Graph revision:'
                )}
              </dt>
              <dd>{status.revision}</dd>
            </div>
          </dl>
        </>
      )}
      {!status && !readProblem && (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'auto.components.settings.LocalModulesPane.loading',
            'Checking local module status…'
          )}
        </p>
      )}
      {visiblePending && !confirmation && (
        <p role="status" className="text-xs text-muted-foreground">
          {pendingLabel(visiblePending)}
        </p>
      )}
      {problem && !confirmation && (
        <p role="alert" className={PROBLEM_CLASS}>
          {problem}
        </p>
      )}
      {status?.enabled && (
        <>
          {status.available && (
            <LocalModuleSelection
              status={status}
              busy={busy}
              locked={locked}
              rootInput={rootInput}
              draft={draft}
              replaceId={replaceId}
              reviewed={reviewed}
              onDraftChange={changeDraft}
              onBrowse={browse}
              onCommand={execute}
              onReplace={(binding) => replace(binding, true)}
              onCancelReplacement={() => {
                setReplaceId(null)
                setReviewed(null)
                setCommandError(null)
              }}
            />
          )}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-medium">
                {translate('auto.components.settings.LocalModulesPane.bindings', 'Source bindings')}
              </h4>
              <Button
                size="xs"
                variant="outline"
                disabled={locked}
                onClick={(event) => {
                  confirmationTrigger.current = event.currentTarget
                  setCommandError(null)
                  setConfirmation({ action: 'reset' })
                }}
              >
                {translate(
                  'auto.components.settings.LocalModulesPane.reset',
                  'Reset local modules'
                )}
              </Button>
            </div>
            {status.bindings.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {translate(
                  'auto.components.settings.LocalModulesPane.noBindings',
                  'No source bindings.'
                )}
              </p>
            ) : (
              <div className="divide-y divide-border/60 rounded-lg border border-border/60">
                {status.bindings.map((binding) => (
                  <LocalModuleBindingRow
                    key={binding.id}
                    binding={binding}
                    disabled={locked}
                    command={command}
                    onStatus={applyStatus}
                    onReplace={(source) => replace(source, false)}
                    onAction={(action, id) => void execute({ action, id })}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {status && (status.enabled || status.windows.length > 0) && (
        <LocalModuleWindows windows={status.windows} revision={status.revision} />
      )}
      {confirmation && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setConfirmation(null)
              setCommandError(null)
            }
          }}
        >
          <DialogContent
            surface="security"
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              const trigger = confirmationTrigger.current
              confirmationTrigger.current = null
              if (trigger?.isConnected) {
                event.preventDefault()
                trigger.focus()
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {confirmation.action === 'reset'
                  ? translate(
                      'auto.components.settings.LocalModulesPane.reset',
                      'Reset local modules'
                    )
                  : translate(
                      'auto.components.settings.LocalModulesPane.cascadeTitle',
                      'Detach dependent bindings'
                    )}
              </DialogTitle>
              <DialogDescription>
                {confirmation.action === 'reset'
                  ? translate(
                      'auto.components.settings.LocalModulesPane.resetHelp',
                      'Remove all source bindings and restore the installed graph. Local development mode stays enabled.'
                    )
                  : translate(
                      'auto.components.settings.LocalModulesPane.cascadeHelp',
                      'Detach this source and every binding that depends on it. Source files are not changed.'
                    )}
              </DialogDescription>
            </DialogHeader>
            {confirmation.action === 'detach' && (
              <LocalModulePaths
                title={translate(
                  'auto.components.settings.LocalModulesPane.cascadeBindings',
                  'Bindings reported by the host'
                )}
                paths={[confirmation.id, ...confirmation.blockers]}
              />
            )}
            {problem && (
              <p role="alert" className={PROBLEM_CLASS}>
                {problem}
              </p>
            )}
            {visiblePending && (
              <p role="status" className="text-xs text-muted-foreground">
                {pendingLabel(visiblePending)}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="ghost" disabled={busy}>
                  {translate('auto.components.settings.LocalModulesPane.cancel', 'Cancel')}
                </Button>
              </DialogClose>
              <Button
                variant="destructive"
                disabled={locked}
                onClick={() =>
                  void execute(
                    confirmation.action === 'reset'
                      ? { action: 'reset' }
                      : { action: 'detach', id: confirmation.id, cascade: true }
                  )
                }
              >
                {confirmation.action === 'reset'
                  ? translate(
                      'auto.components.settings.LocalModulesPane.confirmReset',
                      'Reset to installed modules'
                    )
                  : translate(
                      'auto.components.settings.LocalModulesPane.confirmCascade',
                      'Detach all affected bindings'
                    )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
