import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { Check, Plus } from 'lucide-react-native'
import type { InheritedTag } from '../../../src/shared/worktree-tags/inherited-tags'
import {
  TAG_NAME_MAX,
  isValidTagName,
  normalizeTagName
} from '../../../src/shared/worktree-tags/worktree-tag-types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { newWorktreeFormStyles as formStyles } from './new-worktree-form-styles'

/** Unchosen tags listed before the search has to narrow them. */
const LISTED_TAGS_MAX = 12
const TAG_HIT_SLOP = { top: 6, bottom: 6 }

export function NewWorkspaceTagsField({
  hostTagNames,
  inherited,
  value,
  onChange,
  disabled = false
}: {
  hostTagNames: readonly string[]
  /** What the new workspace gets from its project or groups, whatever is chosen here. */
  inherited: readonly InheritedTag[]
  value: readonly string[]
  onChange: (tags: string[]) => void
  disabled?: boolean
}) {
  useMobileColorScheme()
  const [search, setSearch] = useState('')
  const chosenKeys = new Set(value.map(normalizeTagName))
  const needle = normalizeTagName(search)
  const matches = hostTagNames.filter((name) => {
    const key = normalizeTagName(name)
    return !chosenKeys.has(key) && key.includes(needle)
  })
  const listed = matches.slice(0, LISTED_TAGS_MAX)
  const existing = hostTagNames.find((name) => normalizeTagName(name) === needle)
  const canCreate = isValidTagName(search) && existing === undefined && !chosenKeys.has(needle)

  const inheritedNames = inherited
    .map((tag) => tag.name)
    .filter((name) => !chosenKeys.has(normalizeTagName(name)))

  function add(name: string): void {
    onChange([...value, name])
    setSearch('')
  }

  function submitSearch(): void {
    if (canCreate) {
      add(search.trim())
    } else if (existing !== undefined && !chosenKeys.has(needle)) {
      add(existing)
    }
  }

  return (
    <View style={formStyles.field}>
      <Text style={formStyles.label}>Tags</Text>
      <TextInput
        style={formStyles.input}
        value={search}
        onChangeText={setSearch}
        onSubmitEditing={submitSearch}
        submitBehavior="submit"
        maxLength={TAG_NAME_MAX}
        editable={!disabled}
        accessibilityLabel="Search tags"
        placeholder="Search or create a tag"
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.tags}>
        {value.map((name) => (
          <Pressable
            key={normalizeTagName(name)}
            hitSlop={TAG_HIT_SLOP}
            accessibilityRole="checkbox"
            accessibilityLabel={name}
            accessibilityState={{ checked: true, disabled }}
            disabled={disabled}
            style={[styles.tag, styles.tagChosen]}
            onPress={() =>
              onChange(value.filter((other) => normalizeTagName(other) !== normalizeTagName(name)))
            }
          >
            <Check size={12} color={colors.textPrimary} />
            <Text style={styles.tagText} numberOfLines={1}>
              {name}
            </Text>
          </Pressable>
        ))}
        {listed.map((name) => (
          <Pressable
            key={normalizeTagName(name)}
            hitSlop={TAG_HIT_SLOP}
            accessibilityRole="checkbox"
            accessibilityLabel={name}
            accessibilityState={{ checked: false, disabled }}
            disabled={disabled}
            style={styles.tag}
            onPress={() => add(name)}
          >
            <Text style={styles.tagText} numberOfLines={1}>
              {name}
            </Text>
          </Pressable>
        ))}
        {canCreate ? (
          <Pressable
            hitSlop={TAG_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={`Create tag ${search.trim()}`}
            disabled={disabled}
            style={styles.tag}
            onPress={() => add(search.trim())}
          >
            <Plus size={12} color={colors.textPrimary} />
            <Text style={styles.tagText} numberOfLines={1}>
              {`Create “${search.trim()}”`}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {matches.length > listed.length ? (
        <Text
          style={styles.more}
        >{`${matches.length - listed.length} more. Search to narrow.`}</Text>
      ) : null}
      {inheritedNames.length > 0 ? (
        <Text
          style={styles.more}
        >{`Inherited from its project or group: ${inheritedNames.join(', ')}`}</Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: '100%',
    minHeight: 32,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.sm
  },
  tagChosen: {
    backgroundColor: colors.bgRaised,
    borderColor: colors.textSecondary
  },
  tagText: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: 13
  },
  more: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    marginTop: spacing.xs
  }
}))
