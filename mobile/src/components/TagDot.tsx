import { View } from 'react-native'
import type { WorktreeTagColor } from '../../../src/shared/worktree-tags/worktree-tag-types'
import { tagDotColor } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** A tag's color beside its name; decorative, since the name always shows too. */
export function TagDot({ color, size = 8 }: { color: WorktreeTagColor | null; size?: number }) {
  useMobileColorScheme()
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: tagDotColor(color)
      }}
    />
  )
}
