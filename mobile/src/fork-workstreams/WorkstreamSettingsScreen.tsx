import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import { WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import type { Workstream } from '../../../src/shared/fork-workstreams/workstream-types'
import { RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import { RuntimeHostDescriptorSchema } from '../../../src/shared/runtime-host-descriptor'
import type { ExpectedRuntimeSource } from '../../../src/shared/runtime-rpc-envelope'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { hostStatusProbe, readProbedHostStatus } from '../transport/host-status-probe-operations'
import type { RpcClient, SendRequestOptions } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import {
  addWorkstreamRule,
  getWorkstream,
  removeWorkstreamRule,
  setWorkstreamLiaisonEnabled,
  updateWorkstreamSettings
} from './workstream-management-rpc'

const CONNECTED_ONLY = { failWhenDisconnected: true } as const

async function readOwnerSource(client: RpcClient): Promise<ExpectedRuntimeSource | null> {
  if (client.carriesRpcEnvelope?.() === false) {
    return null
  }
  const reply = await hostStatusProbe.request(client, undefined, CONNECTED_ONLY)
  const status = readProbedHostStatus(reply)?.status
  const descriptor = RuntimeHostDescriptorSchema.safeParse(status?.hostDescriptor)
  const runtimeId = reply._meta?.runtimeId
  return runtimeId &&
    descriptor.success &&
    status?.deviceScope === 'mobile' &&
    status.capabilities?.includes(WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY) &&
    status.capabilities.includes(RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY)
    ? { sourceId: descriptor.data.installationId, runtimeId }
    : null
}

async function readOwnedSettings(client: RpcClient, id: string, options: SendRequestOptions) {
  const { workstream } = await runRpcOperation(client, getWorkstream, { id }, options)
  if (workstream.id !== id || workstream.ownerHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error('The workstream did not come from its owner.')
  }
  return workstream
}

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

export function WorkstreamSettingsScreen({ client, id }: { client: RpcClient; id: string }) {
  const [epoch] = useState(() => ({
    generation: client.getGeneration?.(),
    connectedAt: client.getLastConnectedAt()
  }))
  const [retired, setRetired] = useState(false)
  const active = useRef(false)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState<{ record: Workstream; options: SendRequestOptions } | null>(
    null
  )
  const [draftRule, setDraftRule] = useState('')
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set())
  const [liaison, setLiaison] = useState<boolean | null>(null)
  const [workerStarts, setWorkerStarts] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)

  useLayoutEffect(() => {
    active.current = true
    const unsubscribe = client.onStateChange((state) => {
      if (
        state !== 'connected' ||
        client.getGeneration?.() !== epoch.generation ||
        client.getLastConnectedAt() !== epoch.connectedAt
      ) {
        active.current = false
        setRetired(true)
      }
    })
    return () => {
      active.current = false
      unsubscribe()
    }
  }, [client, epoch])

  const isCurrent = useCallback(
    () =>
      active.current &&
      client.getState() === 'connected' &&
      client.getGeneration?.() === epoch.generation &&
      client.getLastConnectedAt() === epoch.connectedAt,
    [client, epoch]
  )

  useEffect(() => {
    if (!isCurrent()) {
      setRetired(true)
      return
    }
    let reading = true
    void (async () => {
      try {
        const expectedRuntimeSource = await readOwnerSource(client)
        if (!reading || !isCurrent()) {
          return
        }
        if (!expectedRuntimeSource) {
          setUnsupported(true)
          return
        }
        const options = { ...CONNECTED_ONLY, envelope: { expectedRuntimeSource } }
        const record = await readOwnedSettings(client, id, options)
        if (reading && isCurrent()) {
          setLoaded({ record, options })
        }
      } catch {
        if (reading && isCurrent()) {
          setError('Couldn’t load workstream settings.')
        }
      }
    })()
    return () => {
      reading = false
    }
  }, [client, id, isCurrent, readAttempt])

  const record = loaded?.record
  const savedLiaison = record?.settings.liaisonEnabled === true
  const savedWorkerStarts = record?.settings.autoApproveWorkerStarts === true
  const nextLiaison = liaison ?? savedLiaison
  const nextWorkerStarts = workerStarts ?? savedWorkerStarts
  const newRule = draftRule.trim()
  const changed =
    nextLiaison !== savedLiaison ||
    nextWorkerStarts !== savedWorkerStarts ||
    newRule !== '' ||
    removed.size > 0
  const disabled = busy || error !== null || record?.archivedAt !== null

  const clearDraft = () => {
    setLiaison(null)
    setWorkerStarts(null)
    setDraftRule('')
    setRemoved(new Set())
  }

  const save = async () => {
    if (!loaded || disabled || !changed || saving.current) {
      return
    }
    if (!isCurrent()) {
      setRetired(true)
      return
    }
    const { options } = loaded
    saving.current = true
    setBusy(true)
    try {
      // These existing RPCs are separate writes. Stop at the first refusal or owner change.
      if (newRule) {
        await runRpcOperation(client, addWorkstreamRule, { id, text: newRule }, options)
      }
      for (const ruleId of removed) {
        if (!isCurrent()) {
          return
        }
        await runRpcOperation(client, removeWorkstreamRule, { id, ruleId }, options)
      }
      if (nextLiaison !== savedLiaison && isCurrent()) {
        await runRpcOperation(
          client,
          setWorkstreamLiaisonEnabled,
          { id, enabled: nextLiaison },
          options
        )
      }
      if (nextWorkerStarts !== savedWorkerStarts && isCurrent()) {
        await runRpcOperation(
          client,
          updateWorkstreamSettings,
          { id, autoApproveWorkerStarts: nextWorkerStarts },
          options
        )
      }
      if (isCurrent()) {
        const updated = await readOwnedSettings(client, id, options)
        if (isCurrent()) {
          setLoaded({ record: updated, options })
          clearDraft()
        }
      }
    } catch {
      if (isCurrent()) {
        setError('Some changes may have been saved. Reload settings to check.')
      }
    } finally {
      saving.current = false
      if (isCurrent()) {
        setBusy(false)
      } else if (active.current) {
        setRetired(true)
      }
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {retired ? (
        <Text accessibilityRole="alert" style={styles.detail}>
          Connection changed. Go back and reopen settings to check the saved changes.
        </Text>
      ) : unsupported ? (
        <Text style={styles.detail}>This connection does not support Workstream settings.</Text>
      ) : error ? (
        <View style={styles.row}>
          <Text accessibilityRole="alert" style={[styles.rowText, styles.error]}>
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reload"
            onPress={() => {
              if (!isCurrent()) {
                setRetired(true)
                return
              }
              clearDraft()
              setError(null)
              setLoaded(null)
              setReadAttempt((attempt) => attempt + 1)
            }}
          >
            <Text style={styles.action}>Reload</Text>
          </Pressable>
        </View>
      ) : !record ? (
        <ActivityIndicator color={colors.textSecondary} accessibilityLabel="Loading settings" />
      ) : (
        <>
          <SettingSwitch
            label="Workstream liaison"
            detail="Talk to the liaison from the dashboard."
            checked={nextLiaison}
            disabled={disabled}
            onChange={setLiaison}
          />
          <SettingSwitch
            label="Start workers without asking"
            detail="Only for future worker starts in repos where this workstream already has a worktree on that host."
            checked={nextWorkerStarts}
            disabled={disabled}
            onChange={setWorkerStarts}
          />
          <Text style={styles.detail}>
            {
              'After QA, mark the draft ready from its review page. Workstreams do not do this automatically.'
            }
          </Text>
          <Text accessibilityRole="header" style={styles.heading}>
            Standing rules
          </Text>
          {(record.rules ?? [])
            .filter((rule) => rule.removedAt === null)
            .map((rule) => {
              const pendingRemoval = removed.has(rule.id)
              return (
                <View key={rule.id} style={styles.row}>
                  <View style={styles.rowText}>
                    <Text style={styles.text}>{rule.text}</Text>
                    {pendingRemoval ? <Text style={styles.detail}>Removed on save</Text> : null}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${pendingRemoval ? 'Keep' : 'Remove'} rule: ${rule.text}`}
                    disabled={disabled}
                    onPress={() => {
                      setRemoved((previous) => {
                        const next = new Set(previous)
                        if (next.has(rule.id)) {
                          next.delete(rule.id)
                        } else {
                          next.add(rule.id)
                        }
                        return next
                      })
                    }}
                  >
                    <Text style={styles.action}>{pendingRemoval ? 'Keep' : 'Remove'}</Text>
                  </Pressable>
                </View>
              )
            })}
          <TextInput
            style={styles.input}
            accessibilityLabel="New standing rule"
            placeholder="New standing rule"
            placeholderTextColor={colors.textMuted}
            value={draftRule}
            onChangeText={setDraftRule}
            editable={!disabled}
            multiline
          />
          {record.archivedAt !== null ? (
            <Text style={styles.detail}>Archived workstreams are read-only.</Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Save changes"
              disabled={disabled || !changed}
              onPress={() => void save()}
              style={({ pressed }) => [
                styles.save,
                (disabled || !changed || pressed) && styles.saveMuted
              ]}
            >
              <Text style={styles.saveText}>Save changes</Text>
            </Pressable>
          )}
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
  save: {
    alignItems: 'center',
    borderRadius: radii.input,
    backgroundColor: colors.accent,
    padding: spacing.md
  },
  saveMuted: { opacity: 0.45 },
  saveText: { fontSize: typography.bodySize, color: colors.bgBase, fontWeight: '600' }
}))
