import { toast } from 'sonner'
import type { DesktopPairingNotification } from '../../../shared/desktop-pairing-notification'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'

type DesktopPairingNotificationApi = {
  consumePendingPairingNotifications?: () => Promise<DesktopPairingNotification[]>
  onPairingNotification?: (callback: () => void) => () => void
}

type RevokeResult = { revoked: boolean; alreadyRevoked?: boolean }

export type DesktopPairingNotificationDeps = {
  openSettingsPage: AppState['openSettingsPage']
  openSettingsTarget: AppState['openSettingsTarget']
  revokeDevice: (args: { deviceId: string }) => Promise<RevokeResult>
  revokeRuntimeAccess: (args: { deviceId: string }) => Promise<RevokeResult>
}

export function subscribeToDesktopPairingNotifications(
  api: DesktopPairingNotificationApi | undefined,
  onNotification: (notification: DesktopPairingNotification) => void
): () => void {
  let active = true
  let draining = false
  let pendingRedrain = false

  const drain = (): void => {
    if (!api?.consumePendingPairingNotifications) {
      return
    }
    if (draining) {
      pendingRedrain = true
      return
    }
    draining = true
    void api
      .consumePendingPairingNotifications()
      .then((notifications) => {
        for (const notification of notifications) {
          onNotification(notification)
        }
      })
      .catch(() => {})
      .finally(() => {
        draining = false
        if (pendingRedrain && active) {
          pendingRedrain = false
          drain()
        }
      })
  }

  const unsubscribe = api?.onPairingNotification?.(() => drain()) ?? (() => {})
  // Why: main queues notices raised while the renderer was still mounting.
  drain()

  return () => {
    active = false
    unsubscribe()
  }
}

// Why: a link minted from the CLI, or a client on this machine or the open internet, is the case worth a second look.
function needsAttention(notification: DesktopPairingNotification): boolean {
  return (
    notification.kind === 'cli-offer-created' ||
    notification.source === 'loopback' ||
    notification.source === 'public'
  )
}

function noticeTitle(notification: DesktopPairingNotification): string {
  if (notification.kind === 'cli-offer-created') {
    return notification.scope === 'mobile'
      ? translate(
          'auto.hooks.desktopPairingNotification.cliMobileTitle',
          'Mobile pairing link created'
        )
      : translate(
          'auto.hooks.desktopPairingNotification.cliRuntimeTitle',
          'Remote access link created'
        )
  }
  return notification.scope === 'mobile'
    ? translate('auto.hooks.desktopPairingNotification.pairedMobileTitle', 'Phone paired')
    : translate('auto.hooks.desktopPairingNotification.pairedRuntimeTitle', 'Remote client paired')
}

function deviceNameOf(notification: DesktopPairingNotification): string {
  return notification.kind === 'device-paired' && notification.deviceName.trim()
    ? notification.deviceName.trim()
    : translate('auto.hooks.desktopPairingNotification.defaultDeviceName', 'A device')
}

function noticeDescription(notification: DesktopPairingNotification): string {
  if (notification.kind === 'cli-offer-created') {
    return translate(
      'auto.hooks.desktopPairingNotification.cliBody',
      'Created from the command line on this computer. Revoke it if you did not run quirky pair.'
    )
  }
  const deviceName = deviceNameOf(notification)
  switch (notification.source) {
    case 'loopback':
      return translate(
        'auto.hooks.desktopPairingNotification.pairedLoopbackBody',
        '{{deviceName}} connected from this computer. Revoke access if you did not expect this.',
        { deviceName }
      )
    case 'public':
      return translate(
        'auto.hooks.desktopPairingNotification.pairedPublicBody',
        '{{deviceName}} connected from an external network. Revoke access if you did not expect this.',
        { deviceName }
      )
    case 'tailnet':
      return translate(
        'auto.hooks.desktopPairingNotification.pairedTailnetBody',
        '{{deviceName}} connected over Tailnet.',
        { deviceName }
      )
    case 'private':
      return translate(
        'auto.hooks.desktopPairingNotification.pairedLocalNetworkBody',
        '{{deviceName}} connected on your local network.',
        { deviceName }
      )
  }
}

export function showDesktopPairingNotificationToast(
  notification: DesktopPairingNotification,
  deps: DesktopPairingNotificationDeps
): void {
  // Why: one ID per device, so a first connection replaces the earlier CLI-link toast in place.
  const id = `desktop-pairing:${notification.deviceId}`

  const openSettings = (): void => {
    deps.openSettingsTarget({
      pane: notification.scope === 'mobile' ? 'mobile' : 'servers',
      repoId: null
    })
    deps.openSettingsPage()
  }

  const revoke = async (): Promise<void> => {
    let result: RevokeResult
    try {
      result =
        notification.scope === 'mobile'
          ? await deps.revokeDevice({ deviceId: notification.deviceId })
          : await deps.revokeRuntimeAccess({ deviceId: notification.deviceId })
    } catch {
      result = { revoked: false }
    }
    if (result.revoked || result.alreadyRevoked === true) {
      toast.success(
        translate('auto.hooks.desktopPairingNotification.revokedTitle', 'Access revoked'),
        {
          id,
          position: 'top-right',
          description:
            notification.kind === 'cli-offer-created'
              ? translate(
                  'auto.hooks.desktopPairingNotification.revokedOfferBody',
                  'This pairing link can no longer be used.'
                )
              : translate(
                  'auto.hooks.desktopPairingNotification.revokedDeviceBody',
                  '{{deviceName}} has been disconnected and can no longer connect.',
                  { deviceName: deviceNameOf(notification) }
                )
        }
      )
      return
    }
    toast.error(
      translate(
        'auto.hooks.desktopPairingNotification.revokeErrorTitle',
        'Could not revoke access'
      ),
      {
        id,
        position: 'top-right',
        description: translate(
          'auto.hooks.desktopPairingNotification.revokeErrorBody',
          'Open Settings to review connected devices.'
        ),
        duration: Infinity,
        action: {
          label: translate('auto.hooks.desktopPairingNotification.manage', 'Manage'),
          onClick: openSettings
        }
      }
    )
  }

  const show = needsAttention(notification) ? toast.warning : toast.info
  show(noticeTitle(notification), {
    id,
    position: 'top-right',
    description: noticeDescription(notification),
    // Why: a security notice stays until the owner acts on it or dismisses it.
    duration: Infinity,
    action: {
      label: translate('auto.hooks.desktopPairingNotification.manage', 'Manage'),
      onClick: openSettings
    },
    cancel: {
      label: translate('auto.hooks.desktopPairingNotification.revoke', 'Revoke'),
      onClick: () => {
        void revoke()
      }
    }
  })
}
