import { useEffect, useRef, useState } from 'react'
import { Pressable, Switch, Text, View } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { MOBILE_AUTOMATIONS_RUNTIME_CAPABILITY } from '../../../src/shared/automation-runtime-capabilities'
import type { AutomationOwnerPrecondition } from '../../../src/shared/automation-owner-precondition'
import { ConfirmModal } from '../components/ConfirmModal'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useHostStatusGates } from '../transport/host-status-gates'
import type { RpcClient } from '../transport/rpc-client'
import type { HostProfile, ConnectionState } from '../transport/types'
import {
  homeAutomationList,
  homeAutomationRunNow,
  homeAutomationRuns,
  homeAutomationUpdate,
  type HomeAutomation,
  type HomeAutomationRun,
  type HomeAutomationSelector
} from './mobile-home-automation-operations'

type Row = { automation: HomeAutomation; selector: HomeAutomationSelector }

export function MobileHomeAutomations({
  hosts,
  clients
}: {
  hosts: readonly HostProfile[]
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[]
}) {
  useMobileColorScheme()
  return hosts.length === 0 ? (
    <Text style={styles.detail}>Connect to a computer to see its automations.</Text>
  ) : (
    hosts.map((host) => {
      const entry = clients.find((candidate) => candidate.hostId === host.id)
      return entry?.state === 'connected' ? (
        <HostAutomations key={host.id} host={host} client={entry.client} />
      ) : null
    })
  )
}

function HostAutomations({ host, client }: { host: HostProfile; client: RpcClient }) {
  const gates = useHostStatusGates({ hostId: host.id, client, connState: 'connected' })
  const supported =
    !gates.statusPending &&
    gates.statusReadable &&
    gates.hostCapabilities.includes(MOBILE_AUTOMATIONS_RUNTIME_CAPABILITY)
  return (
    <View style={styles.hostGroup}>
      <Text style={styles.heading}>{host.name}</Text>
      {supported ? (
        <AutomationList client={client} />
      ) : (
        <Text style={styles.detail}>
          {gates.statusPending
            ? 'Checking automation support…'
            : gates.statusReadable
              ? 'Update Quirky on this computer to manage automations.'
              : 'Could not check automation support.'}
        </Text>
      )}
    </View>
  )
}

function AutomationList({ client }: { client: RpcClient }) {
  const [result, setResult] = useState<{ rows: Row[] } | { error: string } | null>(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void homeAutomationList
      .request(client, {})
      .then((reply) => {
        if (!active) {
          return
        }
        const { automations, items } = homeAutomationList.interpret(reply)
        const selectors = new Map(items.map((item) => [item.automationId, item.selector]))
        setResult({
          rows: automations.flatMap((automation) => {
            const selector = selectors.get(automation.id)
            return selector ? [{ automation, selector }] : []
          })
        })
      })
      .catch((error: unknown) => {
        if (active) {
          setResult({ error: errorMessage(error) })
        }
      })
    return () => {
      active = false
    }
  }, [client, reload])

  if (!result) {
    return <Text style={styles.detail}>Loading automations…</Text>
  }
  if ('error' in result) {
    return (
      <>
        <Text accessibilityRole="alert" style={styles.detail}>
          {result.error}
        </Text>
        <AutomationButton
          label="Retry"
          onPress={() => {
            setResult(null)
            setReload((count) => count + 1)
          }}
        />
      </>
    )
  }
  if (result.rows.length === 0) {
    return <Text style={styles.detail}>No automations. Create one on this computer in Quirky.</Text>
  }
  return (
    <View style={styles.rows}>
      {result.rows.map(({ automation, selector }) => (
        <AutomationRow
          key={JSON.stringify([automation.id, selector])}
          automation={automation}
          selector={selector}
          client={client}
        />
      ))}
    </View>
  )
}

function AutomationRow({ automation, selector, client }: Row & { client: RpcClient }) {
  const id = automation.id
  const [enabled, setEnabled] = useState(automation.enabled)
  const [expanded, setExpanded] = useState(false)
  const [confirmRun, setConfirmRun] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [runs, setRuns] = useState<HomeAutomationRun[] | null>(null)
  const [selectedRun, setSelectedRun] = useState<string | null>(null)
  const pending = useRef(false)
  const orphan = selector.kind === 'orphan'
  const expectedOwner: AutomationOwnerPrecondition =
    selector.kind === 'ssh' ? { selector } : { selector: { kind: selector.kind } }

  async function act(operation: 'toggle' | 'run' | 'history'): Promise<void> {
    if (pending.current || client.getState() !== 'connected') {
      return
    }
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      if (operation === 'toggle') {
        const reply = await homeAutomationUpdate.request(client, {
          id,
          expectedOwner,
          updates: { enabled: !enabled }
        })
        setEnabled(homeAutomationUpdate.interpret(reply).automation.enabled)
      } else if (operation === 'run') {
        const reply = await homeAutomationRunNow.request(client, { id, expectedOwner })
        const { run } = homeAutomationRunNow.interpret(reply)
        setRuns((current) => [run, ...(current?.filter((item) => item.id !== run.id) ?? [])])
      } else {
        const reply = await homeAutomationRuns.request(client, {
          automationId: id,
          expectedOwner,
          limit: 10,
          preview: true
        })
        setRuns(homeAutomationRuns.interpret(reply).runs)
      }
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <View style={styles.automation}>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          style={styles.disclosure}
          onPress={() => {
            setExpanded(!expanded)
            if (!expanded && runs === null) {
              void act('history')
            }
          }}
        >
          {expanded ? (
            <ChevronDown size={16} color={colors.textMuted} />
          ) : (
            <ChevronRight size={16} color={colors.textMuted} />
          )}
          <View style={styles.copy}>
            <Text style={styles.title}>{automation.name}</Text>
            <Text style={styles.detail}>
              {orphan ? selector.issue : enabled ? 'Scheduled' : 'Paused'}
            </Text>
          </View>
        </Pressable>
        {!orphan ? (
          <Switch
            accessibilityLabel={`Schedule ${automation.name}`}
            disabled={busy}
            value={enabled}
            onValueChange={() => void act('toggle')}
          />
        ) : null}
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {expanded ? (
        <View style={styles.history}>
          <View style={styles.actions}>
            {!orphan ? (
              <AutomationButton
                label="Run now"
                onPress={() => setConfirmRun(true)}
                disabled={busy}
              />
            ) : null}
            <AutomationButton
              label="Refresh runs"
              onPress={() => void act('history')}
              disabled={busy}
            />
          </View>
          {busy ? (
            <Text style={styles.detail}>Working…</Text>
          ) : runs?.length === 0 ? (
            <Text style={styles.detail}>No runs yet.</Text>
          ) : null}
          {runs?.map((run) => (
            <View key={run.id}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: selectedRun === run.id }}
                onPress={() => setSelectedRun(selectedRun === run.id ? null : run.id)}
              >
                <Text style={styles.title}>{run.title}</Text>
                <Text style={styles.detail}>
                  {run.status.replaceAll('_', ' ')} · {new Date(run.scheduledFor).toLocaleString()}
                </Text>
              </Pressable>
              {selectedRun === run.id ? (
                <Text selectable style={styles.detail}>
                  {run.error || run.outputSnapshot?.content || 'No output recorded.'}
                  {run.outputSnapshot?.truncated ? '\nOutput truncated.' : ''}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      <ConfirmModal
        visible={confirmRun}
        title="Run automation?"
        message={`Start ${automation.name} on its configured host?`}
        confirmLabel="Run now"
        onConfirm={() => {
          setConfirmRun(false)
          void act('run')
        }}
        onCancel={() => setConfirmRun(false)}
      />
    </View>
  )
}

function AutomationButton({
  label,
  onPress,
  disabled = false
}: {
  label: string
  onPress: () => void
  disabled?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={styles.button}
      onPress={onPress}
    >
      <Text style={disabled ? styles.detail : styles.title}>{label}</Text>
    </Pressable>
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The computer did not accept the automation request.'
}

const styles = themedStyleSheet(() => ({
  hostGroup: { marginBottom: spacing.lg, gap: spacing.sm },
  heading: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textSecondary },
  rows: { backgroundColor: colors.bgPanel, borderRadius: radii.card, overflow: 'hidden' },
  automation: {
    borderBottomWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.md
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  disclosure: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  copy: { flex: 1 },
  title: { color: colors.textPrimary, fontSize: typography.bodySize },
  detail: { color: colors.textSecondary, fontSize: typography.metaSize },
  error: { color: colors.statusRed, fontSize: typography.metaSize, paddingBottom: spacing.sm },
  history: { paddingBottom: spacing.md, gap: spacing.sm },
  actions: { flexDirection: 'row', gap: spacing.sm },
  button: {
    alignSelf: 'flex-start',
    padding: spacing.sm,
    borderRadius: radii.button,
    backgroundColor: colors.bgRaised
  }
}))
