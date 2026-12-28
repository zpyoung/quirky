import { Button } from '@/components/ui/button'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import {
  selectExecutionHostDisplayLabel,
  selectWorktreeHostDisplayLabel
} from '@/lib/execution-host-display-label'
import { useAppStore } from '@/store'
import {
  closeChatUnavailableDialog,
  enableChatAndRelaunch,
  startRefusedChatInTerminal,
  useChatUnavailableDialogState,
  type ChatUnavailableDialogState
} from './chat-unavailable-dialog-store'
import { openChatPluginSettings } from './open-chat-plugin-settings'

function useRequestHostLabel(request: ChatUnavailableDialogState['request'] | undefined): string {
  const label = useAppStore((app) => {
    if (!request) {
      return null
    }
    return request.selectedExecutionHostId
      ? selectExecutionHostDisplayLabel(app, request.selectedExecutionHostId)
      : selectWorktreeHostDisplayLabel(app, request.worktreeId)
  })
  return label ?? translate('components.chatPlugin.slot.thisMac', 'this Mac')
}

/**
 * The New Chat choice when Chat can't start: it explains why and offers Enable Chat, Plugin
 * settings or Start in terminal. It starts nothing until the user picks one.
 */
export function ChatUnavailableDialog(): React.JSX.Element {
  const dialog = useChatUnavailableDialogState()
  const chatDisabled = useAppStore((app) => app.settings?.chatPluginEnabled === false)
  const host = useRequestHostLabel(dialog?.request)
  const status = dialog?.status ?? 'default'
  const loading = status === 'loading'

  const description =
    status === 'loading'
      ? translate('components.chatPlugin.launch.checking', 'Checking Chat support on {{host}}…', {
          host
        })
      : status === 'error'
        ? translate(
            'components.chatPlugin.launch.incompatible',
            'This host can’t open Chat. Update {{host}} or start a separate terminal session.',
            { host }
          )
        : chatDisabled
          ? translate(
              'components.chatPlugin.launch.disabledBody',
              'Chat is disabled. Enable it, or start a separate terminal session.'
            )
          : translate(
              'components.chatPlugin.launch.defaultBody',
              'Start a new conversation on {{host}}.',
              { host }
            )

  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (!open) {
          closeChatUnavailableDialog()
        }
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {translate('components.chatPlugin.plugins.name', 'Quirky Chat')}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => {
              closeChatUnavailableDialog()
              openChatPluginSettings()
            }}
          >
            {translate('components.chatPlugin.slot.pluginSettings', 'Plugin settings')}
          </Button>
          {dialog?.request.engine !== PI_BOLT_AGENT_ID && (
            <Button
              variant={status === 'error' ? 'default' : 'outline'}
              disabled={loading}
              onClick={() => void startRefusedChatInTerminal()}
            >
              {translate('components.chatPlugin.launch.startInTerminal', 'Start in terminal')}
            </Button>
          )}
          {status === 'error' ? null : (
            <Button disabled={loading} onClick={() => void enableChatAndRelaunch()}>
              {chatDisabled
                ? translate('components.chatPlugin.launch.enableChat', 'Enable Chat')
                : translate('components.chatPlugin.launch.startChat', 'Start Chat')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
