import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { MessageSquarePlus, SquareTerminal } from 'lucide-react-native'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { MobileAgentIcon } from '../components/MobileAgentIcon'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { useClipboardWriter } from '../platform/clipboard'
import type { MobileNewTabAgentOption } from '../session/mobile-new-tab-agent-options'
import { historyActionAvailability, type HistoryHandoff } from './mobile-history-actions'
import { styles } from './agent-history-styles'

export function MobileHistoryActionSheets(props: {
  session: AiVaultSession | null
  capabilities: readonly string[] | undefined
  onAction: (session: AiVaultSession, action: 'handoff' | 'fork') => void
  onCloseActions: () => void
  handoff: HistoryHandoff | null
  onCloseHandoff: () => void
  onLaunchHandoff: (handoff: HistoryHandoff, agent: MobileNewTabAgentOption, prompt: string) => void
}) {
  const { session, handoff } = props
  const [mode, setMode] = useState<'focused' | 'full'>('focused')
  const available = session ? historyActionAvailability(session, props.capabilities) : null
  const updateHint = 'Update Quirky on the recording host.'
  return (
    <>
      <ActionSheetModal
        visible={session !== null}
        title={session?.title || 'Saved session'}
        onClose={props.onCloseActions}
        actions={
          session && available
            ? [
                {
                  label: 'Hand off to another agent',
                  icon: MessageSquarePlus,
                  disabled: !available.handoffSupported,
                  hint: available.handoffSupported
                    ? 'Start a new agent with this session as context.'
                    : updateHint,
                  closeBeforePress: true,
                  onPress: () => props.onAction(session, 'handoff')
                },
                ...(available.fork
                  ? [
                      {
                        label: 'Resume in New CLI',
                        icon: SquareTerminal,
                        disabled: !available.supported,
                        hint: available.supported
                          ? 'Open a copy without changing the saved session.'
                          : updateHint,
                        closeBeforePress: true,
                        onPress: () => props.onAction(session, 'fork')
                      }
                    ]
                  : [])
              ]
            : []
        }
      />
      <ActionSheetModal
        visible={handoff !== null}
        title="Hand off to another agent"
        message={handoff?.session.title}
        onClose={() => {
          setMode('focused')
          props.onCloseHandoff()
        }}
        actions={
          handoff?.agents.map((agent) => ({
            label: agent.label,
            renderIcon: () => <MobileAgentIcon agentId={agent.agent} size={17} />,
            closeBeforePress: true,
            onPress: () => {
              const prompt = mode === 'full' ? handoff.prompts.full : handoff.prompts.focused
              if (prompt) {
                props.onLaunchHandoff(handoff, agent, prompt)
              }
            }
          })) ?? []
        }
      >
        {handoff?.prompts.full ? (
          <MobileSegmentedControl
            segments={[
              { value: 'focused', label: 'Latest status' },
              { value: 'full', label: 'Full transcript' }
            ]}
            selected={mode}
            onSelect={setMode}
            fill
          />
        ) : null}
      </ActionSheetModal>
    </>
  )
}

export function HistoryHandoffRecovery({ prompt, open }: { prompt: string; open: () => void }) {
  const clipboard = useClipboardWriter()
  const [message, setMessage] = useState<string | null>(null)
  return (
    <View style={styles.cardMetaRow}>
      {prompt ? (
        <Pressable
          accessibilityRole="button"
          style={styles.retryButton}
          onPress={() => {
            void clipboard.writeText(prompt).then(
              () => setMessage('Context copied'),
              () => setMessage('Could not copy context')
            )
          }}
        >
          <Text style={styles.retryText}>Copy context</Text>
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" style={styles.retryButton} onPress={open}>
        <Text style={styles.retryText}>Open agent</Text>
      </Pressable>
      {message ? <Text style={styles.resumeBannerText}>{message}</Text> : null}
    </View>
  )
}
