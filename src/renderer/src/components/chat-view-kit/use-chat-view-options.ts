import { useMemo, useSyncExternalStore, useCallback } from 'react'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-chat-permission-mode'
import { pickerModeRows } from '../../../../shared/native-chat-picker-rules'
import type { SessionOptionDescriptor } from '../../../../shared/native-chat-session-options'
import type { ChatViewOption, useChatOptions } from '../../../../packages/plugin-sdk/chat-view'
import { useHostStructuredAgent } from '@/runtime/use-host-structured-agent'
import { translate } from '@/i18n/i18n'
import { usePickerNotices } from '../chat/composer/picker-notice'
import { modelPopoverControls, selectedChoice } from '../chat/composer/settings-options'
import { useBotComposerPermissionLabel } from '../chat/session/use-bot-composer-permission-label'
import type { ChatViewKitSession } from './use-chat-view-kit-session'
import { useStableCallback } from './use-stable-callback'
import { sameJson, useStableByContent } from './use-stable-by-content'

type Offered = ChatViewOption & { settable: boolean; toggle: boolean }

function toggleChoices() {
  return [
    { id: 'true', label: translate('components.chatViewKit.optionOn', 'On') },
    { id: 'false', label: translate('components.chatViewKit.optionOff', 'Off') }
  ]
}

function offeredOption(descriptor: SessionOptionDescriptor): Offered {
  const { id, label, kind, settable } = descriptor
  return kind.type === 'select'
    ? {
        id,
        label,
        settable,
        toggle: false,
        value: kind.currentValue ?? '',
        choices: kind.choices.map((choice) => ({ id: choice.value, label: choice.label }))
      }
    : {
        id,
        label,
        settable,
        toggle: true,
        value: String(kind.currentValue),
        choices: toggleChoices()
      }
}

/** The options the built-in composer's chips offer, with the same ones withheld. */
function offeredOptions(
  snapshot: readonly SessionOptionDescriptor[],
  withheld: { all: boolean; permission: boolean; planModeAvailable: boolean }
): Offered[] {
  if (withheld.all) {
    return []
  }
  const { model, effort, extras } = modelPopoverControls(snapshot)
  const options = [model, effort, ...extras].flatMap((descriptor) =>
    descriptor ? [offeredOption(descriptor)] : []
  )
  const mode = snapshot.find((entry) => entry.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  const rows = pickerModeRows(snapshot, withheld.planModeAvailable)
  if (mode && rows.length > 0 && !withheld.permission) {
    options.push({
      ...offeredOption(mode),
      choices: rows.map((row) => ({ id: row.value, label: row.label }))
    })
  }
  return options
}

/** `useChatOptions`: the session's options, set through the picker's own path. */
export function useChatViewOptions(session: ChatViewKitSession): ReturnType<typeof useChatOptions> {
  const { wiring, target, avatar } = session
  const { controller, agent, ownerWorktreeId } = wiring
  const surface = controller.optionSurface
  const settings = useMemo(
    () => ({ surface, setOption: controller.setStructuredOption }),
    [surface, controller.setStructuredOption]
  )
  const subscribe = useCallback(
    (onChange: () => void) => surface.subscribe(() => onChange()),
    [surface]
  )
  const snapshot = useSyncExternalStore(subscribe, () => surface.getSnapshot())
  const picks = usePickerNotices(settings)
  const planModeAvailable = useHostStructuredAgent(target, agent)?.capabilities.planMode === true
  const fixedPermission = useBotComposerPermissionLabel(
    ownerWorktreeId ?? undefined,
    target.kind === 'local' ? null : target.environmentId
  )
  const withheld = {
    // The avatar's composer shows no model or permission picker.
    all: avatar !== undefined,
    permission: fixedPermission !== undefined,
    planModeAvailable
  }
  const offered = useStableByContent(offeredOptions(snapshot, withheld), sameJson)
  const modelDescriptor = snapshot.find((entry) => entry.id === 'model')
  const picked = modelDescriptor ? selectedChoice(modelDescriptor) : undefined
  const model = useStableByContent(
    picked ? { id: picked.value, label: picked.label } : null,
    sameJson
  )
  const setOption = useStableCallback(async (id: string, value: string): Promise<void> => {
    // Read anew: the listed choices are in the view's hands.
    const option = offeredOptions(surface.getSnapshot(), withheld).find((entry) => entry.id === id)
    // The pickers live in the composer, so a chat that shows none takes no pick.
    if (
      !wiring.composerOffered ||
      !option?.settable ||
      !option.choices.some((choice) => choice.id === value)
    ) {
      return
    }
    if (id === 'model') {
      await picks.pickModel(value)
    } else if (id === 'effort') {
      await picks.pickEffort(value)
    } else if (id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
      await picks.pickMode(value)
    } else {
      await controller.setStructuredOption(id, option.toggle ? value === 'true' : value)
    }
  })
  return useMemo(
    () => ({
      model,
      options: offered.map(({ id, label, value, choices }) => ({ id, label, value, choices })),
      setOption
    }),
    [model, offered, setOption]
  )
}
