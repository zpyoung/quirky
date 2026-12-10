import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import {
  cancelManagedRuntimeInstall,
  installManagedRuntime,
  removeManagedRuntime
} from '@/runtime/managed-runtime-install-status'
import type { ManagedRuntimeInstallObservation } from '@/runtime/use-managed-runtime-install'
import { LoadingSpinner } from '../LoadingSpinner'
import { Button } from '../ui/button'
import { Progress } from '../ui/progress'
import {
  managedRuntimeInstallView,
  type ManagedRuntimeInstallAction
} from './managed-runtime-install-view'
import { ManagedRuntimeActionsMenu } from './ManagedRuntimeActionsMenu'
import { ManagedRuntimeLinkButton } from './ManagedRuntimeLinkButton'

/** Settings' install state and actions for a managed runtime on its chat host. */
export function ManagedRuntimeInstallRow(props: {
  observation: Extract<ManagedRuntimeInstallObservation, { kind: 'active' }>
  agentLabel: string
  children: (line: React.ReactNode, actions: React.ReactNode) => React.ReactNode
  /** A sign-in runs the installed server, so Install and Remove wait for it; Cancel does not. */
  signInRunning?: boolean
}): React.JSX.Element {
  const { observation, agentLabel } = props
  // A click holds its button until the host answers, so a double click starts nothing twice.
  const [pending, setPending] = useState<'install' | 'cancel' | 'remove' | null>(null)
  const view = managedRuntimeInstallView(observation.snapshot, agentLabel, pending === 'cancel')
  const [refusal, setRefusal] = useState<string | null>(null)
  const { subject } = observation
  const act = (kind: 'install' | 'cancel' | 'remove', request: () => Promise<void>): void => {
    setPending(kind)
    setRefusal(null)
    void request()
      .catch((cause: unknown) =>
        setRefusal(
          cause instanceof Error
            ? cause.message
            : kind === 'cancel'
              ? translate(
                  'components.managed-runtime.cancelFailed',
                  "Couldn't cancel the installation. Try again."
                )
              : translate('components.managed-runtime.failed', 'Installation failed. Try again.')
        )
      )
      .finally(() => setPending(null))
  }
  const alert = refusal ?? view.error
  const button = view.prominent ? view.action : null
  const action = button ? null : view.action
  const removable = observation.removable && view.removable
  const held = pending !== null || props.signInRunning === true
  const primary = (chosen: ManagedRuntimeInstallAction) => () =>
    chosen.kind === 'cancel'
      ? cancelManagedRuntimeInstall(subject, chosen.operationId)
      : installManagedRuntime(subject)
  const line = (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-4 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums"
    >
      {view.status !== null ? (
        <span className="flex min-w-0 items-center gap-1.5">
          {view.busy ? <LoadingSpinner className="size-3 shrink-0" /> : null}
          <span className="min-w-0 wrap-anywhere">
            {view.spokenStatus === null ? (
              view.status
            ) : (
              <>
                <span aria-hidden="true">{view.status}</span>
                <span className="sr-only">{view.spokenStatus}</span>
              </>
            )}
          </span>
        </span>
      ) : null}
      {alert ? (
        <span role="alert" className="min-w-0 basis-full wrap-anywhere text-destructive">
          {alert}
        </span>
      ) : null}
      {view.progress !== null || action ? (
        <div
          className={cn(
            'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1',
            view.progress !== null && 'flex-auto basis-36'
          )}
        >
          {view.progress !== null ? (
            <Progress
              value={view.progress}
              className="h-1 max-w-44 flex-1 basis-16"
              aria-label={translate('components.managed-runtime.progress', '{{agent}} download', {
                agent: agentLabel
              })}
            />
          ) : null}
          {action ? (
            <ManagedRuntimeLinkButton
              disabled={action.kind === 'cancel' ? pending !== null : held}
              onClick={() => act(action.kind, primary(action))}
            >
              {action.label}
            </ManagedRuntimeLinkButton>
          ) : null}
        </div>
      ) : null}
      {view.note ? <span className="min-w-0 wrap-anywhere">{view.note}</span> : null}
    </div>
  )
  const menu = view.menuAction
  const install = menu && { label: menu.label, onSelect: () => act(menu.kind, primary(menu)) }
  const remove = removable ? () => act('remove', () => removeManagedRuntime(subject)) : null
  return (
    <>
      {props.children(
        line,
        <>
          {button ? (
            <Button
              size="xs"
              disabled={button.kind === 'cancel' ? pending !== null : held}
              onClick={() => act(button.kind, primary(button))}
            >
              {button.label}
            </Button>
          ) : null}
          {install || remove ? (
            <ManagedRuntimeActionsMenu
              agentLabel={agentLabel}
              host={subject.target}
              install={install}
              onRemove={remove}
              disabled={held}
            />
          ) : null}
        </>
      )}
    </>
  )
}
