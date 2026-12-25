import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { Check, ChevronDown, ChevronUp, Plus } from 'lucide-react-native'
import { MOBILE_TAG_COLORS_RUNTIME_CAPABILITY } from '../../../src/shared/worktree-runtime-capabilities'
import {
  TAG_NAME_MAX,
  normalizeTagName,
  type WorktreeTagColor
} from '../../../src/shared/worktree-tags/worktree-tag-types'
import { newWorktreeFormStyles as formStyles } from '../components/new-worktree-form-styles'
import { TagDot } from '../components/TagDot'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useWorkspaceServer } from '../transport/workspace-server'
import {
  TAG_EDITS_OFFLINE_NOTE,
  TAG_RENAME_DESKTOP_NOTE,
  TAG_STILL_SENDING_NOTE
} from '../worktree/workspace-options-copy'
import { searchTags, type CatalogTag } from '../worktree/workspace-tag-catalog'
import type { Worktree } from '../worktree/workspace-list-types'
import { getWorktreeRowIdentity, isSameWorktreeRow } from '../worktree/worktree-host-row-identity'
import { hostScreenStyles } from './host-screen-styles'
import { TagSwatchRow, tagColorLabel } from './tag-swatch-row'
import type { HostScreenController } from './use-host-screen-controller'
import { OptionRowList } from './workspace-option-rows'

/** Tags listed before the search has to narrow them; assigned ones come first. */
const LISTED_TAGS_MAX = 30

/** Assigns, creates and colors the tags of one workspace, on the host that owns it. */
export function WorkspaceTagsSheet({
  controller,
  row
}: {
  controller: HostScreenController
  row: Worktree
}) {
  useMobileColorScheme()
  const { actions, client, connState, hostCapabilities, state, tags } = controller
  const { executionHost } = actions.ownerForRow(row)
  const { server } = useWorkspaceServer({
    client,
    connState,
    desktopCapabilities: hostCapabilities,
    executionHost: executionHost ?? undefined
  })
  const canColor =
    hostCapabilities.includes(MOBILE_TAG_COLORS_RUNTIME_CAPABILITY) &&
    (server === null ||
      server.gates.hostCapabilities.includes(MOBILE_TAG_COLORS_RUNTIME_CAPABILITY))

  // The list's own copy of the row, so a tag changed elsewhere shows here too.
  const current = state.worktrees.find((other) => isSameWorktreeRow(other, row)) ?? row
  const assigned = new Set(tags.tagsOf(current).map(normalizeTagName))
  // Set at open and by a create only, so a row doesn't jump away under the finger that toggled it.
  const [firstKeys, setFirstKeys] = useState<ReadonlySet<string>>(assigned)
  const [search, setSearch] = useState('')
  const [coloring, setColoring] = useState<string | null>(null)
  const [newColor, setNewColor] = useState<WorktreeTagColor | null>(null)

  const { refresh, clearFailure } = tags
  useEffect(() => void refresh(), [refresh])
  useEffect(() => clearFailure, [clearFailure])

  const { matches, exact, creatable } = searchTags(tags.catalog, search)
  const ordered = [
    ...matches.filter((tag) => firstKeys.has(tag.key)),
    ...matches.filter((tag) => !firstKeys.has(tag.key))
  ]
  const listed = ordered.slice(0, LISTED_TAGS_MAX)
  const identity = getWorktreeRowIdentity(row)
  const inherited = (current.inheritedTags ?? []).filter(
    (name) => !assigned.has(normalizeTagName(name))
  )

  const setAssigned = (name: string, next: boolean, color: WorktreeTagColor | null) =>
    tags.setAssigned(current, name, next, { canCreateColored: canColor, color })
  const create = (name: string) => {
    setAssigned(name, true, newColor)
    setFirstKeys((keys) => new Set(keys).add(normalizeTagName(name)))
    setSearch('')
    setNewColor(null)
  }
  const submitSearch = () => {
    if (creatable !== null) {
      create(creatable)
    } else if (exact) {
      setAssigned(exact.name, true, exact.color)
      setSearch('')
    }
  }

  return (
    <View testID="workspace-tags-sheet">
      <View style={formStyles.header}>
        <Text style={formStyles.title}>Tags</Text>
        <Text style={hostScreenStyles.filterModalSubtitle} numberOfLines={1}>
          {row.displayName || row.repo}
        </Text>
        <TagEditStatusLine
          tags={tags}
          rowIdentity={identity}
          connected={connState === 'connected'}
        />
      </View>
      <TextInput
        style={[formStyles.input, styles.search]}
        value={search}
        onChangeText={setSearch}
        onSubmitEditing={submitSearch}
        submitBehavior="submit"
        maxLength={TAG_NAME_MAX}
        accessibilityLabel="Search tags"
        placeholder="Search or create a tag"
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {creatable !== null ? (
        <View style={hostScreenStyles.filterGroup}>
          <Pressable
            style={hostScreenStyles.filterRow}
            accessibilityRole="button"
            accessibilityLabel={`Create tag ${creatable}`}
            onPress={() => create(creatable)}
          >
            <Plus size={14} color={colors.textPrimary} />
            <Text
              style={hostScreenStyles.filterRowText}
              numberOfLines={1}
            >{`Create “${creatable}”`}</Text>
          </Pressable>
          {canColor ? <TagSwatchRow value={newColor} onChange={setNewColor} /> : null}
        </View>
      ) : null}
      {listed.length > 0 ? (
        <View style={hostScreenStyles.filterGroup}>
          <OptionRowList>
            {listed.map((tag) => (
              <TagRow
                key={tag.key}
                tag={tag}
                assigned={assigned.has(tag.key)}
                onToggle={() => setAssigned(tag.name, !assigned.has(tag.key), tag.color)}
                coloring={coloring === tag.key}
                onToggleColoring={
                  canColor
                    ? () => setColoring((open) => (open === tag.key ? null : tag.key))
                    : undefined
                }
                onRecolor={(color) => tags.recolor(tag, color)}
              />
            ))}
          </OptionRowList>
        </View>
      ) : creatable === null ? (
        <Text style={styles.note}>{search.trim() ? 'No tags match.' : 'No tags yet.'}</Text>
      ) : null}
      {ordered.length > listed.length ? (
        <Text
          style={styles.note}
        >{`${ordered.length - listed.length} more. Search to narrow.`}</Text>
      ) : null}
      {inherited.length > 0 ? (
        <Text
          style={styles.note}
        >{`Inherited from its project or group: ${inherited.join(', ')}`}</Text>
      ) : null}
      <Text style={styles.note}>{TAG_RENAME_DESKTOP_NOTE}</Text>
    </View>
  )
}

/** Where this workspace's edits stand; quiet once every host has answered. */
function TagEditStatusLine({
  tags,
  rowIdentity,
  connected
}: {
  tags: HostScreenController['tags']
  rowIdentity: string
  connected: boolean
}) {
  useMobileColorScheme()
  const waiting = tags.pending.some(
    (edit) => edit.kind === 'recolor' || edit.rowIdentity === rowIdentity
  )
  if (tags.failure !== null) {
    return (
      <Text style={styles.failure} accessibilityRole="alert">
        {tags.failure}
      </Text>
    )
  }
  if (!connected) {
    return <Text style={hostScreenStyles.filterModalSubtitle}>{TAG_EDITS_OFFLINE_NOTE}</Text>
  }
  return waiting ? (
    <View style={hostScreenStyles.optionPending} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.textMuted} />
      <Text style={hostScreenStyles.filterModalSubtitle}>{TAG_STILL_SENDING_NOTE}</Text>
    </View>
  ) : null
}

function TagRow({
  tag,
  assigned,
  onToggle,
  coloring,
  onToggleColoring,
  onRecolor
}: {
  tag: CatalogTag
  assigned: boolean
  onToggle: () => void
  coloring: boolean
  /** Absent when the host takes no colors from a phone. */
  onToggleColoring: (() => void) | undefined
  onRecolor: (color: WorktreeTagColor | null) => void
}) {
  useMobileColorScheme()
  const Chevron = coloring ? ChevronUp : ChevronDown
  return (
    <View>
      <View style={styles.tagRow}>
        <Pressable
          style={[hostScreenStyles.filterRow, styles.tagToggle]}
          accessibilityRole="checkbox"
          accessibilityLabel={tag.name}
          accessibilityState={{ checked: assigned }}
          onPress={onToggle}
        >
          <TagDot color={tag.color} />
          <Text style={hostScreenStyles.filterRowText} numberOfLines={1}>
            {tag.name}
          </Text>
          {assigned ? <Check size={14} color={colors.textPrimary} /> : null}
        </Pressable>
        {onToggleColoring ? (
          <Pressable
            style={styles.colorToggle}
            accessibilityRole="button"
            accessibilityLabel={`Color of ${tag.name}, ${tagColorLabel(tag.color)}`}
            accessibilityState={{ expanded: coloring }}
            onPress={onToggleColoring}
          >
            <Chevron size={16} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {coloring ? <TagSwatchRow value={tag.color} onChange={onRecolor} /> : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  search: {
    marginBottom: spacing.md
  },
  tagRow: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  tagToggle: {
    flex: 1
  },
  colorToggle: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 44
  },
  note: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.xs,
    marginBottom: spacing.sm
  },
  failure: {
    color: colors.statusRed,
    fontSize: 13,
    marginTop: spacing.xs
  }
}))
