import { useEffect, useMemo, useRef, useState } from 'react'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import {
  captureHostIdentityFence,
  isHostIdentityFenceCurrent,
  type HostIdentityFence
} from '@/store/host-catalog-fencing'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { runtimeHostContactForEntry } from '../../../../shared/runtime-host-contact'
import {
  TERMINAL_LIMIT_RUNTIME_CAPABILITY,
  terminalLimitInputMaximum,
  type TerminalLimitStatus
} from '../../../../shared/terminal-limit-policy'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { SearchableSetting } from './SearchableSetting'
import { SettingsRow } from './SettingsFormControls'
import { useSettingsHostScope } from './settings-host-scope-context'
import { getTerminalLimitSearchEntry } from './terminal-advanced-platform-search'

const REQUEST_TIMEOUT_MS = 5_000

export function TerminalLimitSetting(): React.JSX.Element {
  const { scope } = useSettingsHostScope()
  const environmentId = scope.target.kind === 'environment' ? scope.target.environmentId : null
  const available =
    useAppStore(
      (state) =>
        environmentId === null ||
        runtimeHostContactForEntry(state.runtimeStatusByEnvironmentId.get(environmentId))
          .verdict === 'live'
    ) && scope.available
  const revision = useAppStore((state) => {
    if (environmentId === null) {
      return ''
    }
    const host = state.runtimeEnvironments.find((item) => item.id === environmentId)
    const contact = state.runtimeStatusByEnvironmentId.get(environmentId)
    return `${host?.pairingRevision ?? host?.createdAt}:${getRuntimeEnvironmentConnectionGeneration(environmentId)}:${contact?.hostContactEpoch}`
  })
  return (
    <TerminalLimitField
      key={`${environmentId ?? 'local'}:${revision}:${available}`}
      environmentId={environmentId}
      available={available}
    />
  )
}

function TerminalLimitField({
  environmentId,
  available
}: {
  environmentId: string | null
  available: boolean
}): React.JSX.Element {
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }),
    [environmentId]
  )
  const [status, setStatus] = useState<TerminalLimitStatus | null>()
  const [draft, setDraft] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const request = useRef<{
    controller: AbortController
    fence: HostIdentityFence
  }>(null)
  const saving = useRef(false)
  useEffect(() => {
    if (!available) {
      return
    }
    const controller = new AbortController()
    const fence = captureHostIdentityFence({ target, at: 'local' })
    request.current = { controller, fence }
    const read = async (): Promise<TerminalLimitStatus | null> => {
      if (
        target.kind === 'environment' &&
        !(await runtimeEnvironmentSupportsCapability(
          target.environmentId,
          TERMINAL_LIMIT_RUNTIME_CAPABILITY,
          REQUEST_TIMEOUT_MS
        ))
      ) {
        return null
      }
      try {
        return await callRuntimeRpc<TerminalLimitStatus | null>(
          target,
          'terminalDaemon.limit',
          undefined,
          {
            signal: controller.signal,
            timeoutMs: REQUEST_TIMEOUT_MS,
            expectedEnvironmentPairingRevision: fence.pairingRevision
          }
        )
      } catch (error) {
        if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
          return null
        }
        throw error
      }
    }
    void read().then(
      (result) => {
        if (!controller.signal.aborted) {
          if (isHostIdentityFenceCurrent(fence)) {
            setStatus(result)
          } else {
            setFailed(true)
          }
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setFailed(true)
        }
      }
    )
    return () => controller.abort()
  }, [target, available, refresh])

  const maximum = terminalLimitInputMaximum(status?.systemPtyLimit ?? null)
  const valid =
    draft === null || (/^\d+$/.test(draft) && Number(draft) >= 1 && Number(draft) <= maximum)
  const commit = async (): Promise<void> => {
    if (!request.current || !status?.editable || draft === null || saving.current || !valid) {
      return
    }
    const { controller, fence } = request.current
    const assertCurrent = (): void => {
      if (controller.signal.aborted || !isHostIdentityFenceCurrent(fence)) {
        throw new Error('Terminal settings target changed')
      }
    }
    const maxTerminals = Number(draft)
    if (maxTerminals === status.maxTerminals && !status.savedUnreadable) {
      setDraft(null)
      return
    }
    saving.current = true
    setBusy(true)
    setFailed(false)
    try {
      assertCurrent()
      const confirmed: TerminalLimitStatus | null = await callRuntimeRpc(
        target,
        'terminalDaemon.setLimit',
        { maxTerminals, daemonNonce: status.daemonNonce },
        {
          signal: controller.signal,
          timeoutMs: REQUEST_TIMEOUT_MS,
          expectedEnvironmentPairingRevision: fence.pairingRevision,
          beforeSend: assertCurrent
        }
      )
      assertCurrent()
      if (!confirmed || confirmed.maxTerminals !== maxTerminals) {
        throw new Error('Terminal limit was not confirmed')
      }
      setStatus(confirmed)
      setDraft(null)
    } catch {
      if (!controller.signal.aborted) {
        setStatus(undefined)
        setFailed(true)
      }
    } finally {
      saving.current = false
      if (!controller.signal.aborted) {
        setBusy(false)
      }
    }
  }
  const { title, description, keywords } = getTerminalLimitSearchEntry()
  const unavailable = !available
    ? translate(
        'settings.terminal.limit.disconnected',
        'Reconnect to this host to view or change its terminal limit.'
      )
    : status === null || (status?.editable === false && status.source !== 'environment')
      ? translate(
          'settings.terminal.limit.unsupported',
          'This host does not support changing the terminal limit.'
        )
      : status?.source === 'environment'
        ? translate(
            'settings.terminal.limit.environment',
            'Remove the environment override on this host to change the limit here.'
          )
        : null
  return (
    <SearchableSetting title={title} description={description} keywords={keywords}>
      <SettingsRow
        alignTop
        label={title}
        labelId="terminal-running-limit-label"
        description={
          <>
            <span className="block">{description}</span>
            {status?.systemPtyLimit != null ? (
              <span className="mt-1 block">
                {translate(
                  'settings.terminal.limit.system',
                  'System PTY limit: {{value}} (total capacity shared with other apps).',
                  {
                    value: status.systemPtyLimit.toLocaleString(getIntlLocale())
                  }
                )}
              </span>
            ) : null}
            {unavailable ? <span className="mt-1 block">{unavailable}</span> : null}
            {status?.savedUnreadable ? (
              <span className="mt-1 block" role="status">
                {translate(
                  'settings.terminal.limit.savedUnreadable',
                  'Could not read the saved limit. Enter a number to replace it.'
                )}
              </span>
            ) : null}
            {failed ? (
              <span className="mt-1 block text-destructive" role="status">
                {translate(
                  'settings.terminal.limit.failed',
                  'Could not confirm the terminal limit.'
                )}
              </span>
            ) : !valid && draft !== '' ? (
              <span className="mt-1 block text-destructive" role="status">
                {translate(
                  'settings.terminal.limit.range',
                  'Enter a whole number from 1 to {{maximum}}.',
                  {
                    maximum: maximum.toLocaleString(getIntlLocale())
                  }
                )}
              </span>
            ) : null}
          </>
        }
        control={
          <div className="flex items-center gap-2">
            <Input
              aria-labelledby="terminal-running-limit-label"
              aria-invalid={!valid && draft !== ''}
              type="number"
              inputMode="numeric"
              min={1}
              max={maximum}
              step={1}
              disabled={!available || !status?.editable || busy}
              placeholder={available && status === undefined && !failed ? '…' : '—'}
              value={draft ?? status?.maxTerminals ?? ''}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => {
                if (draft === '') {
                  setDraft(null)
                } else {
                  void commit()
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commit()
                } else if (event.key === 'Escape') {
                  setDraft(null)
                }
              }}
              className="number-input-clean w-24 tabular-nums"
            />
            {failed ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setFailed(false)
                  setRefresh((value) => value + 1)
                }}
              >
                {translate('settings.terminal.limit.retry', 'Refresh')}
              </Button>
            ) : null}
          </div>
        }
      />
    </SearchableSetting>
  )
}
