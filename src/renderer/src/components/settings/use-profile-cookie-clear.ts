import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import { BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY } from '../../../../shared/browser-runtime-capabilities'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '../confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'

export type ProfileCookieClearHost = {
  id: ExecutionHostId
  kind: 'local' | 'ssh' | 'runtime'
  label: string
}

/** Settings' Clear cookies for the active profile of the selected host; only the person's click clears. */
export function useProfileCookieClear(
  host: ProfileCookieClearHost,
  profileId: string,
  profileLabel: string
) {
  const confirm = useConfirmationDialog()
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const lifetime = useRef({ alive: false })
  useEffect(() => {
    const token = { alive: true }
    lifetime.current = token
    return () => {
      token.alive = false
    }
  }, [])
  const parsedHost = parseExecutionHostId(host.id)
  const environmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const clearsAnyProfile = useAppStore((s) =>
    environmentId
      ? s.runtimeStatusByEnvironmentId
          .get(environmentId)
          ?.status?.capabilities?.includes(BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY) === true
      : false
  )
  // An older server clears only Default's cookies.
  const available = host.kind !== 'runtime' || profileId === 'default' || clearsAnyProfile
  const values = { profile: profileLabel, host: host.label }
  const rowText =
    host.kind === 'runtime'
      ? translate(
          'browser.profileCookieClear.rowServer',
          'Signs you out of every site in {{profile}} on {{host}}, both in pages on this computer and in streamed pages.',
          values
        )
      : host.kind === 'ssh'
        ? translate(
            'browser.profileCookieClear.rowSsh',
            'Signs you out of every site in {{profile}} for {{host}}.',
            values
          )
        : translate(
            'browser.profileCookieClear.rowLocal',
            'Signs you out of every site in {{profile}} on this computer.',
            values
          )

  const onClick = async (): Promise<void> => {
    if (running.current || !available) {
      return
    }
    const token = lifetime.current
    // The dialog names this host and profile; a later host switch must not redirect the clear.
    const target = { hostId: host.id, profileId, serverClearsAnyProfile: clearsAnyProfile }
    const pairingRevision = environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
    running.current = true
    setBusy(true)
    await confirmAndClearProfileCookies({
      target,
      kind: host.kind,
      environmentId,
      pairingRevision,
      values,
      confirm
    }).catch(() => {})
    running.current = false
    if (token.alive) {
      setBusy(false)
    }
  }
  return { available, busy, rowText, onClick }
}

/** The person confirms the named host and profile, then every store of it is cleared. */
async function confirmAndClearProfileCookies({
  target,
  kind,
  environmentId,
  pairingRevision,
  values,
  confirm
}: {
  target: { hostId: ExecutionHostId; profileId: string; serverClearsAnyProfile: boolean }
  kind: ProfileCookieClearHost['kind']
  environmentId: string | null
  pairingRevision: number | undefined
  values: { profile: string; host: string }
  confirm: ConfirmationDialogContextValue
}): Promise<void> {
  const local = kind === 'local'
  const accepted = await confirm({
    title: local
      ? translate(
          'browser.profileCookieClear.confirmTitleLocal',
          'Clear cookies in {{profile}} on this computer?',
          values
        )
      : translate(
          'browser.profileCookieClear.confirmTitle',
          'Clear cookies in {{profile}} on {{host}}?',
          values
        ),
    description:
      kind === 'runtime'
        ? translate(
            'browser.profileCookieClear.confirmDescriptionServer',
            'This signs you out of every site in this profile, both in pages on this computer and in streamed pages. Other profiles and hosts keep their cookies.'
          )
        : translate(
            'browser.profileCookieClear.confirmDescription',
            'This signs you out of every site in this profile. Other profiles and hosts keep their cookies.'
          ),
    confirmLabel: translate('browser.profileCookieClear.clear', 'Clear'),
    cancelLabel: translate('browser.profileCookieClear.cancel', 'Cancel'),
    confirmVariant: 'destructive'
  })
  if (!accepted) {
    return
  }
  // Re-paired while the dialog was open: the confirmed server is gone, so nothing is cleared.
  const repaired =
    environmentId !== null && getRuntimeEnvironmentRevision(environmentId) !== pairingRevision
  const ok =
    !repaired &&
    (await useAppStore.getState().clearBrowserProfileCookies({ ...target, pairingRevision }))
  if (ok) {
    toast.success(
      local
        ? translate(
            'browser.profileCookieClear.clearedLocal',
            'Cleared cookies in {{profile}} on this computer.',
            values
          )
        : translate(
            'browser.profileCookieClear.cleared',
            'Cleared cookies in {{profile}} on {{host}}.',
            values
          )
    )
  } else {
    toast.error(
      local
        ? translate(
            'browser.profileCookieClear.failedLocal',
            "Couldn't clear cookies in {{profile}} on this computer. Try again.",
            values
          )
        : translate(
            'browser.profileCookieClear.failed',
            "Couldn't clear cookies in {{profile}} on {{host}}. Try again.",
            values
          )
    )
  }
}
