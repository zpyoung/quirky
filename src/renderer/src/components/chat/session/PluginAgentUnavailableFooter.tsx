import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { NativeChatPromptSlotNotices } from '@/components/native-chat/NativeChatComposerNotices'
import type { NativeChatComposerNotice } from '@/components/native-chat/native-chat-composer-notice'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { pluginAgentStatusReason, type PluginAgentStatus } from '@/lib/plugin-agent-status'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'
import { switchStructuredDraftEngine } from '@/lib/structured-agent-session-draft-launch'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { HarnessSection } from '../composer/HarnessSection'
import { EngineSection } from '../composer/ModelChip'
import { PluginAgentInstallBox } from '../composer/PluginAgentInstallBox'
import {
  useComposerHarnessSwitch,
  type ComposerHarnessController
} from '../composer/use-composer-harness-switch'
import { useHostHarnessCatalog } from '../composer/use-host-harness-catalog'
import { SwitchErrorRow } from '../turn/SwitchErrorRow'
import { SwitchConfirmDialog } from './SwitchConfirmDialog'

const NO_ENGINES: readonly string[] = []

/**
 * What takes the composer's place when a chat's plugin agent can't run: why, what to do about it,
 * and a way to carry the chat on with another agent. The transcript above stays readable.
 */
export function PluginAgentUnavailableFooter({
  status,
  controller,
  sessionId,
  agent,
  target,
  isVisible,
  worktreeId,
  notices
}: {
  status: PluginAgentStatus
  controller: ComposerHarnessController
  sessionId: string
  agent: string
  target: RuntimeClientTarget
  isVisible: boolean
  worktreeId: string | null
  notices: readonly NativeChatComposerNotice[]
}): React.JSX.Element {
  const [choosing, setChoosing] = useState(false)
  const { harness, confirm, failure } = useComposerHarnessSwitch({
    controller,
    sessionId,
    agent,
    target,
    isVisible
  })
  const { hostLabel, pluginAgent } = useHostHarnessCatalog(target, { hold: isVisible })
  // An unsent chat has nothing on the host to switch, so its launch moves to the other agent.
  const draft = useStructuredAgentSessionLaunchDraft(sessionId)
  const draftEngines = useAppStore(
    useShallow((state) =>
      draft && worktreeId
        ? listRunnableChatEngines(state, worktreeId).filter((engine) => engine !== agent)
        : NO_ENGINES
    )
  )
  const name = structuredAgentLabel(agent, executionHostIdForStructuredTarget(target))
  const canContinue = draft ? draftEngines.length > 0 : harness !== undefined
  const needsPlugins = status.kind === 'plugin-off' || status.kind === 'approval-needed'
  return (
    <div className="pb-3" data-plugin-agent-footer={status.kind}>
      <NativeChatPromptSlotNotices notices={notices} />
      <div className="mx-auto w-full max-w-(--chat-content-max-width) space-y-2 px-3 pt-2 sm:px-4">
        {failure ? (
          <SwitchErrorRow
            text={failure.text}
            onPickAnother={() => setChoosing(true)}
            onOpenAccounts={failure.openAccounts}
            onDismiss={failure.dismiss}
          />
        ) : null}
        <p role="status" className="text-sm">
          <span className="font-medium">{pluginAgentStatusReason(status, name, hostLabel)}</span>{' '}
          {translate('components.chat.pluginAgent.stillReadable', 'You can still read this chat.')}
        </p>
        {status.kind === 'program-missing' || status.kind === 'version-unsupported' ? (
          <PluginAgentInstallBox
            agentName={name}
            hostLabel={hostLabel}
            status={status}
            reasonShown
            onCheckAgain={() => pluginAgent(agent)?.checkAgain()}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          {needsPlugins && target.kind === 'local' ? (
            <Button type="button" size="sm" onClick={() => pluginAgent(agent)?.openPlugins()}>
              {status.kind === 'plugin-off'
                ? translate('components.chat.pluginAgent.turnOn', 'Turn on plugin')
                : translate('components.chat.pluginAgent.review', 'Review in Plugins')}
            </Button>
          ) : null}
          {canContinue ? (
            <Popover open={choosing} onOpenChange={setChoosing}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm">
                  {translate('components.chat.pluginAgent.continue', 'Continue with another agent')}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" side="top" className="w-64 p-1.5">
                {draft && worktreeId ? (
                  <EngineSection
                    choice={{
                      engines: draftEngines.map((id) => ({
                        id,
                        label: structuredAgentLabel(id, executionHostIdForStructuredTarget(target))
                      })),
                      current: null,
                      locked: false,
                      onPick: (engine) => {
                        setChoosing(false)
                        switchStructuredDraftEngine({ worktreeId, sessionId, engine })
                      }
                    }}
                  />
                ) : harness ? (
                  <HarnessSection harness={harness} onSwitched={() => setChoosing(false)} />
                ) : null}
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
      </div>
      {confirm ? <SwitchConfirmDialog {...confirm} /> : null}
    </div>
  )
}
