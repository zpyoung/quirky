import { useCallback, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { useMercuryChangesHost } from './bot-hosts'
import {
  mobileMercuryChangesList,
  mobileMercuryChangesRestore,
  mobileMercuryChangesRetry
} from './mobile-bot-operations'

type Entries = ReturnType<typeof mobileMercuryChangesList.interpret>['entries']
type Item = Entries[number]['items'][number]

const STATUS_TEXT: Record<string, string> = {
  applied: 'Applied',
  pending: 'Waiting for you',
  approving: 'Applying',
  applying: 'Applying',
  stale: 'Changed since proposed',
  refused: 'Refused',
  failed: 'Failed',
  partial: 'Partly applied',
  rejected: 'Declined',
  expired: 'Expired',
  skipped: 'Skipped'
}

function statusText(status: string): string {
  return STATUS_TEXT[status] ?? status
}

/** A proposal outside a plan: its title and status already head the card. */
function standalone(entry: { kind: string; items: unknown[] }): boolean {
  return entry.kind === 'proposal' && entry.items.length === 1
}

function resourceText(resource: Item['resource']): string {
  return resource.kind === 'settings' ? 'Settings' : `${resource.kind} ${resource.id}`
}

/** What Mercury proposed on this Mac and what became of it. A retry or restore opens a new card
 *  you approve in Needs you, like any proposal. */
export function MobileMercuryChanges({
  hostId,
  client,
  connected
}: {
  hostId: string
  client: RpcClient | null
  connected: boolean
}) {
  const served = useMercuryChangesHost(hostId)
  const [entries, setEntries] = useState<Entries>([])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const read = useCallback(async () => {
    if (client === null || !connected || !served) {
      return
    }
    try {
      setEntries(
        mobileMercuryChangesList.interpret(await mobileMercuryChangesList.request(client, {}))
          .entries
      )
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read Mercury changes.')
    }
  }, [client, connected, served])
  useEffect(() => {
    void read()
  }, [read])
  if (!served || entries.length === 0) {
    return null
  }
  const act = async (kind: 'retry' | 'restore', proposalId: string) => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    try {
      const operation = kind === 'retry' ? mobileMercuryChangesRetry : mobileMercuryChangesRestore
      operation.interpret(await operation.request(client, { proposalId }))
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not ask again.')
    } finally {
      setBusy(false)
      await read()
    }
  }
  return (
    <View style={styles.section} testID="mobile-mercury-changes">
      <Text style={styles.heading}>Mercury changes</Text>
      {entries.map((entry) => (
        <View key={entry.id} style={styles.entry}>
          <Text style={styles.title}>{entry.title}</Text>
          <Text style={styles.meta}>{statusText(entry.status)}</Text>
          {entry.items.map((item) => (
            <View key={item.proposalId} style={styles.item}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open === item.proposalId }}
                onPress={() => setOpen(open === item.proposalId ? null : item.proposalId)}
              >
                {standalone(entry) ? (
                  <Text style={styles.meta}>{resourceText(item.resource)}</Text>
                ) : (
                  <>
                    <Text style={styles.itemText}>
                      {item.key === null ? item.summary : `${item.key}: ${item.summary}`}
                    </Text>
                    <Text style={styles.meta}>
                      {`${statusText(item.status)} · ${resourceText(item.resource)}`}
                    </Text>
                  </>
                )}
                {item.reason ? <Text style={styles.meta}>{item.reason}</Text> : null}
              </Pressable>
              {open === item.proposalId ? (
                <Text style={styles.change} selectable>
                  {item.change.join('\n')}
                </Text>
              ) : null}
              {item.canRetry || item.canRestore ? (
                <View style={styles.actions}>
                  {item.canRetry ? (
                    <NeedsYouButton
                      label="Retry"
                      disabled={!connected || busy}
                      onPress={() => void act('retry', item.proposalId)}
                    />
                  ) : null}
                  {item.canRestore ? (
                    <NeedsYouButton
                      label="Restore"
                      disabled={!connected || busy}
                      onPress={() => void act('restore', item.proposalId)}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ))}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  section: { gap: spacing.sm, paddingTop: spacing.lg },
  heading: { fontSize: typography.metaSize, fontWeight: '600', color: colors.textSecondary },
  entry: { gap: spacing.xs, padding: spacing.md, backgroundColor: colors.bgPanel },
  title: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  item: { gap: spacing.xs, paddingTop: spacing.sm },
  itemText: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  change: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textPrimary
  },
  actions: { flexDirection: 'row', gap: spacing.sm },
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
