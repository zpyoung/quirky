import { useState } from 'react'
import { Text, View, type LayoutChangeEvent } from 'react-native'
import { triggerError, triggerSelection } from '../platform/haptics'
import { NeedsYouButton } from './NeedsYouButton'
import { waitLabel } from './needs-you-item-text'
import type { NeedsYouSourceTarget } from './needs-you-source-target'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouOlderAskRow as OlderAskRowModel } from './needs-you-view'
import type { OlderHostAskAnswerOutcome } from './older-host-asks'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/**
 * A pending ask from a host without the Needs you ledger. A select or yes-or-no ask answers in the
 * row; anything longer opens its workspace, where the ask card already handles it.
 */
export function NeedsYouOlderAskRow({
  row,
  now,
  showHost,
  onAnswer,
  onOpenSource,
  onLayoutY
}: {
  row: OlderAskRowModel
  now: number
  showHost: boolean
  onAnswer: (row: OlderAskRowModel, value: string | boolean) => Promise<OlderHostAskAnswerOutcome>
  onOpenSource: (target: NeedsYouSourceTarget) => void
  onLayoutY: (y: number) => void
}) {
  useMobileColorScheme()
  const { ask } = row
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const target: NeedsYouSourceTarget | null =
    ask.worktreeId === null
      ? null
      : {
          kind: 'workspace',
          hostId: row.hostId,
          worktreeId: ask.worktreeId,
          ...(ask.paneKey ? { paneKey: ask.paneKey } : {})
        }

  const answer = async (value: string | boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    const outcome = await onAnswer(row, value)
    setBusy(false)
    if (outcome.kind === 'answered') {
      triggerSelection()
      return
    }
    triggerError()
    setError(outcome.message)
  }

  return (
    <View
      testID="needs-you-older-ask-row"
      style={styles.strip}
      onLayout={(event: LayoutChangeEvent) => onLayoutY(event.nativeEvent.layout.y)}
    >
      <Text style={styles.wait}>
        {ask.waitStartAt === null ? '' : waitLabel(ask.waitStartAt, now)}
      </Text>
      <View style={styles.stripBody}>
        <View style={styles.originRow}>
          {showHost ? (
            <View style={styles.hostChip}>
              <Text style={styles.hostChipLabel}>{row.hostLabel}</Text>
            </View>
          ) : null}
          {ask.header !== null ? <Text style={styles.origin}>{ask.header}</Text> : null}
        </View>
        <Text style={styles.title}>{ask.question}</Text>
        {ask.reply.kind === 'options' ? (
          <View style={styles.actions}>
            {ask.reply.options.map((option) => (
              <NeedsYouButton
                key={option.value}
                label={option.label}
                disabled={busy}
                onPress={() => void answer(option.value)}
              />
            ))}
          </View>
        ) : ask.reply.kind === 'confirm' ? (
          <View style={styles.actions}>
            <NeedsYouButton
              label="Yes"
              tone="primary"
              disabled={busy}
              onPress={() => void answer(true)}
            />
            <NeedsYouButton label="No" disabled={busy} onPress={() => void answer(false)} />
          </View>
        ) : target !== null ? (
          <View style={styles.actions}>
            <NeedsYouButton label="Answer in workspace" onPress={() => onOpenSource(target)} />
          </View>
        ) : null}
        {error !== null ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </View>
  )
}
