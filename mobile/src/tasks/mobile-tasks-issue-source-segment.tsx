import { View, Text, Pressable } from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'
import { issueSourceSlug } from './mobile-tasks-reviewer-linear'

type IssueSourceSlugInput = Parameters<typeof issueSourceSlug>[0]

/** Upstream or origin: which repository a fork's GitHub issues are read from and filed in. */
export function IssueSourceSegment({
  selected,
  upstream,
  origin,
  onSelect
}: {
  selected: string | null | undefined
  upstream: IssueSourceSlugInput
  origin: IssueSourceSlugInput
  onSelect: (preference: 'upstream' | 'origin') => void
}) {
  return (
    <View style={styles.issueSourceSegment}>
      {(['upstream', 'origin'] as const).map((preference) => {
        const active = selected === preference
        const slug = issueSourceSlug(preference === 'upstream' ? upstream : origin)
        return (
          <Pressable
            key={preference}
            style={[
              styles.issueSourceSegmentButton,
              active && styles.issueSourceSegmentButtonActive
            ]}
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(preference)}
          >
            <Text
              style={[styles.issueSourceSegmentText, active && styles.issueSourceSegmentTextActive]}
            >
              {preference === 'upstream' ? 'Upstream' : 'Origin'}
            </Text>
            <Text style={styles.issueSourceSlug} numberOfLines={1}>
              {slug}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}
