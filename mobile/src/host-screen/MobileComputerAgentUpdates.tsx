import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { AgentCliUpdateCheckResult } from '../../../src/shared/agent-cli-update'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/tui-agent-display-names'
import type { RpcClient } from '../transport/rpc-client'
import { desktopAgentUpdatesCheck } from './mobile-computer-update-operations'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobileComputerAgentUpdates({
  client,
  computerName
}: {
  client: RpcClient
  computerName: string
}) {
  const [result, setResult] = useState<AgentCliUpdateCheckResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  async function refresh() {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(
        desktopAgentUpdatesCheck.interpret(
          await desktopAgentUpdatesCheck.request(client, undefined, { failWhenDisconnected: true })
        )
      )
    } catch {
      setError(`Could not check agent CLI updates on ${computerName}.`)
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
      <Text style={styles.secondary}>Install agent updates on {computerName}.</Text>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={[styles.button, busy && styles.disabled]}
        onPress={() => void refresh()}
      >
        <Text style={styles.buttonLabel}>{busy ? 'Checking…' : 'Check agent CLI updates'}</Text>
      </Pressable>
      {result?.updates.length === 0 && !result.updating ? (
        <Text style={styles.secondary}>No agent CLI updates found.</Text>
      ) : null}
      {result?.updates.map((update) => (
        <View key={update.agent} style={styles.item}>
          <Text style={styles.heading}>{TUI_AGENT_DISPLAY_NAMES[update.agent]}</Text>
          <Text style={styles.secondary}>
            {update.installedVersion} → {update.latestVersion}
          </Text>
        </View>
      ))}
      {error ? (
        <Text accessibilityRole="alert" selectable style={styles.error}>
          {error}
        </Text>
      ) : null}
      {result?.updating ? (
        <Text accessibilityLiveRegion="polite" style={styles.secondary}>
          {TUI_AGENT_DISPLAY_NAMES[result.updating]} is already updating.
        </Text>
      ) : null}
    </View>
  )
}
