import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { SAVED_VIEW_NAME_MAX } from '../../../src/shared/workspace-view/workspace-view-ui'
import { newWorktreeFormStyles as formStyles } from '../components/new-worktree-form-styles'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { SAVE_VIEW_NOTE, SAVE_VIEW_TITLE } from '../worktree/workspace-options-copy'
import { hostScreenStyles } from './host-screen-styles'
import type { HostScreenController } from './use-host-screen-controller'
import { SwitchRow } from './workspace-option-rows'

/** Names a new view from what the list shows now; a failed save keeps the name to try again. */
export function WorkspaceViewSavePage({
  settings,
  onSaved
}: Pick<HostScreenController, 'settings'> & { onSaved: () => void }) {
  useMobileColorScheme()
  const [identity] = useState(() => ({ id: `view-${randomV4Uuid()}`, createdAt: Date.now() }))
  const [name, setName] = useState('')
  const [starred, setStarred] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canSave = name.trim().length > 0 && !saving

  const save = async () => {
    if (!canSave) {
      return
    }
    setSaving(true)
    setError(null)
    const failure = await settings.saveView({ kind: 'new', ...identity, name, starred })
    setSaving(false)
    if (failure === null) {
      onSaved()
    } else {
      setError(failure)
    }
  }

  return (
    <View testID="workspace-view-save-page">
      <Text style={styles.note}>{SAVE_VIEW_NOTE}</Text>
      <TextInput
        style={formStyles.input}
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => void save()}
        maxLength={SAVED_VIEW_NAME_MAX}
        accessibilityLabel="View name"
        placeholder="View name"
        placeholderTextColor={colors.textMuted}
        returnKeyType="done"
        autoCorrect={false}
      />
      <View style={[hostScreenStyles.filterGroup, styles.group]}>
        <SwitchRow label="Show as a tab" value={starred} onChange={setStarred} />
      </View>
      {error ? (
        <Text style={hostScreenStyles.optionError} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <Pressable
        style={[styles.save, !canSave && styles.saveDisabled]}
        accessibilityRole="button"
        accessibilityLabel={SAVE_VIEW_TITLE}
        accessibilityState={{ disabled: !canSave, busy: saving }}
        disabled={!canSave}
        onPress={() => void save()}
      >
        <Text style={styles.saveText}>{saving ? 'Saving' : SAVE_VIEW_TITLE}</Text>
      </Pressable>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  note: {
    fontSize: 13,
    color: colors.textMuted,
    paddingHorizontal: spacing.xs,
    marginBottom: spacing.md
  },
  group: {
    marginTop: spacing.md
  },
  save: {
    alignSelf: 'flex-end',
    backgroundColor: colors.textPrimary,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.button
  },
  saveDisabled: {
    opacity: 0.4
  },
  saveText: {
    color: colors.bgBase,
    fontSize: typography.bodySize,
    fontWeight: '600'
  }
}))
