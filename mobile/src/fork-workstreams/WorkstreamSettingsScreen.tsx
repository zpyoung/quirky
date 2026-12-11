import { useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native'
import type { Workstream } from '../../../src/shared/fork-workstreams/workstream-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import {
  addWorkstreamRule,
  getWorkstream,
  removeWorkstreamRule,
  setWorkstreamLiaisonEnabled,
  updateWorkstreamSettings
} from './workstream-management-rpc'

const CONNECTED_WRITE = { failWhenDisconnected: true }

function SettingSwitch({
  label,
  detail,
  checked,
  disabled,
  onChange
}: {
  label: string
  detail: string
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.text}>{label}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
      <Switch
        accessibilityLabel={label}
        value={checked}
        disabled={disabled}
        onValueChange={onChange}
      />
    </View>
  )
}

export function WorkstreamSettingsScreen({
  client,
  id,
  connected,
  onOpenClose
}: {
  client: RpcClient
  id: string
  connected: boolean
  onOpenClose: () => void
}) {
  const [record, setRecord] = useState<Workstream | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)

  useEffect(() => {
    if (!connected) {
      return
    }
    let active = true
    void runRpcOperation(client, getWorkstream, { id }).then(
      ({ workstream }) => {
        if (active) {
          setRecord(workstream)
          setError(null)
        }
      },
      () => {
        if (active) {
          setError('Couldn’t load workstream settings.')
        }
      }
    )
    return () => {
      active = false
    }
  }, [client, connected, id, readAttempt])

  const disabled = !connected || busy || error !== null || record?.archivedAt !== null
  const save = async (apply: () => Promise<void>): Promise<void> => {
    if (disabled) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await apply()
    } catch {
      setError('Couldn’t confirm the change. Check the current settings before trying again.')
    } finally {
      setBusy(false)
    }
  }
  const setPermission = (key: 'autoApproveWorkerStarts' | 'markReadyAfterQa', value: boolean) => {
    void save(async () => {
      const { workstream } = await runRpcOperation(
        client,
        updateWorkstreamSettings,
        { id, [key]: value },
        CONNECTED_WRITE
      )
      setRecord(workstream)
    })
  }

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {!connected ? <Text style={styles.detail}>Reconnect to manage this workstream.</Text> : null}
      {error ? (
        <View style={styles.row}>
          <Text accessibilityRole="alert" style={[styles.rowText, styles.error]}>
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!connected || busy}
            onPress={() => {
              setError(null)
              setRecord(null)
              setReadAttempt((attempt) => attempt + 1)
            }}
          >
            <Text style={styles.action}>Reload</Text>
          </Pressable>
        </View>
      ) : null}
      {record === null ? (
        connected && !error ? (
          <ActivityIndicator color={colors.textSecondary} />
        ) : null
      ) : (
        <>
          <SettingSwitch
            label="Workstream liaison"
            detail="Talk to the liaison from the dashboard."
            checked={record.settings.liaisonEnabled === true}
            disabled={disabled}
            onChange={(enabled) => {
              void save(async () => {
                const { workstream } = await runRpcOperation(
                  client,
                  setWorkstreamLiaisonEnabled,
                  { id, enabled },
                  CONNECTED_WRITE
                )
                setRecord(workstream)
              })
            }}
          />
          <SettingSwitch
            label="Start workers without asking"
            detail="In worktrees of repos this workstream already works in."
            checked={record.settings.autoApproveWorkerStarts === true}
            disabled={disabled}
            onChange={(value) => setPermission('autoApproveWorkerStarts', value)}
          />
          <SettingSwitch
            label="Mark PRs ready for review after QA"
            detail="After QA passes. Merging stays with you."
            checked={record.settings.markReadyAfterQa === true}
            disabled={disabled}
            onChange={(value) => setPermission('markReadyAfterQa', value)}
          />
          <Text accessibilityRole="header" style={styles.heading}>
            Standing rules
          </Text>
          {(record.rules ?? [])
            .filter((rule) => rule.removedAt === null)
            .map((rule) => (
              <View key={rule.id} style={styles.row}>
                <Text style={[styles.rowText, styles.text]}>{rule.text}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove rule: ${rule.text}`}
                  disabled={disabled}
                  onPress={() => {
                    void save(async () => {
                      await runRpcOperation(
                        client,
                        removeWorkstreamRule,
                        { id, ruleId: rule.id },
                        CONNECTED_WRITE
                      )
                      setRecord(
                        (previous) =>
                          previous && {
                            ...previous,
                            rules: previous.rules?.filter((row) => row.id !== rule.id)
                          }
                      )
                    })
                  }}
                >
                  <Text style={styles.action}>Remove</Text>
                </Pressable>
              </View>
            ))}
          <View style={styles.row}>
            <TextInput
              style={[styles.rowText, styles.input]}
              accessibilityLabel="New standing rule"
              placeholder="New standing rule"
              placeholderTextColor={colors.textMuted}
              value={draft}
              onChangeText={setDraft}
              editable={!disabled}
              multiline
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add rule"
              disabled={disabled || !draft.trim()}
              onPress={() => {
                const text = draft.trim()
                if (!text) {
                  return
                }
                void save(async () => {
                  const { rule } = await runRpcOperation(
                    client,
                    addWorkstreamRule,
                    { id, text },
                    CONNECTED_WRITE
                  )
                  setRecord(
                    (previous) =>
                      previous && {
                        ...previous,
                        rules: [...(previous.rules ?? []), rule]
                      }
                  )
                  setDraft('')
                })
              }}
            >
              <Text style={[styles.action, !draft.trim() && styles.detail]}>Add</Text>
            </Pressable>
          </View>
          {!record.oneOff && record.archivedAt === null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close workstream"
              disabled={disabled}
              onPress={onOpenClose}
              style={styles.close}
            >
              <Text style={styles.action}>Close workstream…</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </ScrollView>
  )
}

const styles = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowText: { flex: 1, minWidth: 0, gap: spacing.xs },
  heading: {
    marginTop: spacing.sm,
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  detail: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.bodySize, color: colors.statusRed },
  input: {
    borderRadius: radii.input,
    padding: spacing.sm,
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    backgroundColor: colors.bgPanel,
    borderColor: colors.borderSubtle,
    borderWidth: 1
  },
  action: { fontSize: typography.bodySize, color: colors.accent, paddingVertical: spacing.sm },
  close: { alignSelf: 'flex-start', marginTop: spacing.md }
}))
