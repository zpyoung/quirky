import { toast } from 'sonner'
import type { DesktopBrowserBridgeController } from '../../../../shared/desktop-browser-bridge-host-control-contract'
import { translate } from '@/i18n/i18n'
import { BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID } from '@/lib/settings-navigation-types'
import { useAppStore } from '@/store'

export const REMOTE_HOST_BROWSER_CONTROL_CHANGED_EVENT =
  'quirky:remote-host-browser-control-changed'

const noticedTargets = new Set<string>()

function noticeId(targetId: string): string {
  return `remote-host-browser-control:${targetId}`
}

export function remoteHostBrowserControlLabel(host: string): string {
  return translate('browserTab.controlledByHost', 'Controlled by {{host}}', { host })
}

export function remoteHostBrowserControlStopLabel(): string {
  return translate('remoteHostBrowserControl.stop', 'Stop controlling')
}

export async function setRemoteHostBrowserControlStopped(
  { targetId, hostLabel }: DesktopBrowserBridgeController,
  stopped: boolean
): Promise<void> {
  const setStopped = window.api?.browser?.setRemoteHostStopped
  if (!setStopped) {
    return
  }
  try {
    await setStopped(targetId, stopped)
    if (!stopped) {
      return
    }
    toast.dismiss(noticeId(targetId))
    toast.success(
      translate('remoteHostBrowserControl.stopped', 'Stopped browser control for {{host}}', {
        host: hostLabel
      }),
      {
        description: translate(
          'remoteHostBrowserControl.stoppedDescription',
          'Re-enable browser control in Browser settings.'
        ),
        action: {
          label: translate('remoteHostBrowserControl.settings', 'Browser settings'),
          onClick: () => {
            const store = useAppStore.getState()
            store.openSettingsTarget({
              pane: 'browser',
              repoId: null,
              sectionId: BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID
            })
            store.openSettingsPage()
          }
        }
      }
    )
  } catch {
    toast.error(
      translate(
        'remoteHostBrowserControl.saveFailed',
        'Couldn’t save the browser control change for {{host}}.',
        { host: hostLabel }
      )
    )
  } finally {
    window.dispatchEvent(new Event(REMOTE_HOST_BROWSER_CONTROL_CHANGED_EVENT))
  }
}

export function noticeRemoteHostBrowserControl(controller: DesktopBrowserBridgeController): void {
  if (!window.api?.browser?.setRemoteHostStopped || noticedTargets.has(controller.targetId)) {
    return
  }
  noticedTargets.add(controller.targetId)
  toast.info(
    translate('remoteHostBrowserControl.started', '{{host}} started controlling a browser tab', {
      host: controller.hostLabel
    }),
    {
      id: noticeId(controller.targetId),
      description: translate(
        'remoteHostBrowserControl.scope',
        'This SSH host can use desktop browser tabs in its own workspaces.'
      ),
      duration: Infinity,
      action: {
        label: remoteHostBrowserControlStopLabel(),
        onClick: () => void setRemoteHostBrowserControlStopped(controller, true)
      }
    }
  )
}
