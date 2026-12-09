import { useState } from 'react'
import { ArrowLeft, SlidersHorizontal, SquareTerminal } from 'lucide-react-native'
import { ActionSheetContent } from '../components/ActionSheetModal'
import { BottomDrawer } from '../components/BottomDrawer'
import type { RpcClient } from '../transport/rpc-client'
import { modelChipLabel } from '../../../src/shared/native-chat-picker-rules'
import { encodeStructuredAgentSessionOptionValue } from '../../../src/shared/structured-agent-session-option-codec'
import { ModelDrawerBody } from './MobileNativeChatSessionOptionPickers'
import type { MobileNewTabAgentOption } from './mobile-new-tab-agent-options'
import { isLaunchOptionId, useMobileAgentLaunchOptions } from './use-mobile-agent-launch-options'

export type MobileTerminalLaunchDraft = {
  client: RpcClient | null
  worktreeId: string
  option: MobileNewTabAgentOption
}

export function MobileTerminalLaunchPicker({
  draft,
  onClose,
  onStart
}: {
  draft: MobileTerminalLaunchDraft
  onClose: () => void
  onStart: (options: Readonly<Record<string, string>>) => Promise<string | undefined>
}) {
  const { client, worktreeId, option } = draft
  const { label, agent, launchDefault } = option
  const [showModels, setShowModels] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [launching, setLaunching] = useState(false)
  const [edited, setEdited] = useState(false)
  const launch = useMobileAgentLaunchOptions({
    client,
    worktreeId,
    engine: agent,
    terminal: true,
    startModel: launchDefault?.model,
    startOptions: launchDefault?.optionValues
  })
  const snapshot = launch.snapshot.filter(({ id, action }) => !action && isLaunchOptionId(id))
  const modelLabel = modelChipLabel(snapshot)
  async function start() {
    if (launching) {
      return
    }
    const options: Record<string, string> = {}
    if (edited) {
      for (const [id, value] of Object.entries(launch.picks)) {
        const wire = value === undefined ? null : encodeStructuredAgentSessionOptionValue(id, value)
        if (wire !== null) {
          options[id] = wire
        }
      }
    }
    setLaunching(true)
    const outcome = await onStart(options)
    if (outcome === 'accepted' || outcome === 'unknown') {
      onClose()
    } else {
      setLaunching(false)
    }
  }

  return (
    <BottomDrawer visible onClose={onClose}>
      <ActionSheetContent
        title={showModels ? 'Model & effort' : label}
        actions={[
          showModels
            ? {
                label: `Back to ${label}`,
                icon: ArrowLeft,
                onPress: () => setShowModels(false)
              }
            : {
                label: 'Model & effort',
                hint: modelLabel ?? 'Agent decides',
                icon: SlidersHorizontal,
                disabled: !launch.descriptors.model || launching,
                onPress: () => setShowModels(true)
              },
          {
            label: `Start ${label}`,
            icon: SquareTerminal,
            loading: launching,
            onPress: () => void start()
          }
        ]}
      >
        {showModels ? (
          <ModelDrawerBody
            snapshot={snapshot}
            model={launch.descriptors.model}
            effort={launch.descriptors.effort}
            locked={launching}
            notice={null}
            moreOpen={moreOpen}
            onToggleMore={() => setMoreOpen((current) => !current)}
            onSetOption={(descriptor, value) => {
              if (isLaunchOptionId(descriptor.id)) {
                setEdited(true)
                launch.pick(descriptor.id, value)
              }
            }}
          />
        ) : null}
      </ActionSheetContent>
    </BottomDrawer>
  )
}
