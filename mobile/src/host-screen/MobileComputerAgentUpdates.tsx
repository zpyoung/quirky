import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { AGENT_CLI_UPDATE_MAX_MS, type AgentCliUpdate } from '../../../src/shared/agent-cli-update'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/tui-agent-display-names'
import { ConfirmModal } from '../components/ConfirmModal'
import { useClipboardWriter } from '../platform/clipboard'
import { openExternalLink } from '../platform/external-link'
import type { RpcClient } from '../transport/rpc-client'
import {
  desktopAgentUpdatesCheck,
  desktopAgentUpdateRun
} from './mobile-computer-update-operations'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobileComputerAgentUpdates({
  client,
  computerName,
  updatesAllowed
}: {
  client: RpcClient
  computerName: string
  updatesAllowed: boolean
}) {
  const [updates, setUpdates] = useState<AgentCliUpdate[] | null>(null)
  const [target, setTarget] = useState<AgentCliUpdate | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const lock = useRef(false)
  const clipboard = useClipboardWriter()

  async function refresh() {
    const result = desktopAgentUpdatesCheck.interpret(
      await desktopAgentUpdatesCheck.request(client)
    )
    setUpdates(result.updates)
    if (result.updating) {
      setMessage(`${TUI_AGENT_DISPLAY_NAMES[result.updating]} is already updating.`)
    }
  }

  async function run(update?: AgentCliUpdate) {
    if (lock.current || (update && !updatesAllowed)) {
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if (update) {
        const outcome = desktopAgentUpdateRun.interpret(
          await desktopAgentUpdateRun.request(
            client,
            { agent: update.agent },
            {
              failWhenDisconnected: true,
              timeoutMs: AGENT_CLI_UPDATE_MAX_MS + 15_000
            }
          )
        )
        if (!outcome.ok) {
          throw new Error(
            outcome.output || `Update did not finish: ${outcome.reason.replaceAll('_', ' ')}.`
          )
        }
        setMessage(`${TUI_AGENT_DISPLAY_NAMES[update.agent]} updated.`)
      }
      await refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not check agent CLI updates.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        Agent CLI updates on {computerName}
      </Text>
      {!updatesAllowed ? (
        <Text style={styles.secondary}>Install agent updates on the computer.</Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={[styles.button, busy && styles.disabled]}
        onPress={() => void run()}
      >
        <Text style={styles.buttonLabel}>{busy ? 'Working…' : 'Check agent CLI updates'}</Text>
      </Pressable>
      {updates?.length === 0 ? (
        <Text style={styles.secondary}>No agent CLI updates found.</Text>
      ) : null}
      {updates?.map((update) => {
        const action = update.action
        return (
          <View key={update.agent} style={styles.item}>
            <Text style={styles.heading}>{TUI_AGENT_DISPLAY_NAMES[update.agent]}</Text>
            <Text style={styles.secondary}>
              {update.installedVersion} → {update.latestVersion}
            </Text>
            {updatesAllowed ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                style={[styles.button, busy && styles.disabled]}
                onPress={() => {
                  if (action.kind === 'update') {
                    setTarget(update)
                  } else if (action.kind === 'command') {
                    void clipboard.writeText(action.command).then(
                      () => setMessage('Command copied. Run it on the computer.'),
                      () => setError('Could not copy the command.')
                    )
                  } else {
                    openExternalLink(action.url)
                  }
                }}
              >
                <Text style={styles.buttonLabel}>
                  {action.kind === 'update'
                    ? 'Update'
                    : action.kind === 'command'
                      ? 'Copy update command'
                      : 'Open instructions'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        )
      })}
      {error ? (
        <Text accessibilityRole="alert" selectable style={styles.error}>
          {error}
        </Text>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={styles.secondary}>
          {message}
        </Text>
      ) : null}
      <ConfirmModal
        visible={updatesAllowed && target != null}
        title={target ? `Update ${TUI_AGENT_DISPLAY_NAMES[target.agent]}?` : 'Update agent CLI?'}
        message="Quirky will run the configured updater on this computer."
        confirmLabel="Update"
        onConfirm={() => {
          if (target) {
            void run(target)
          }
          setTarget(null)
        }}
        onCancel={() => setTarget(null)}
      />
    </View>
  )
}
