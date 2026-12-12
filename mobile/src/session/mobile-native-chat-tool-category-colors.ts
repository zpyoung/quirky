import type { NativeChatToolCategory } from '../../../src/shared/fork-native-chat-coloring/native-chat-tool-category'
import type { MobileColorScheme } from '../theme/mobile-theme'

// Desktop's --tool-* tokens (docs/STYLEGUIDE.md, Tool activity colors) per scheme.
const TOOL_COLORS: Record<MobileColorScheme, Record<NativeChatToolCategory, string>> = {
  light: {
    read: '#2f6a96',
    write: '#8a6100',
    exec: '#24707a',
    search: '#4f4fc4',
    net: '#6a4fb0'
  },
  dark: {
    read: '#8ab4d8',
    write: '#e3b341',
    exec: '#79bfc4',
    search: '#9a9ae6',
    net: '#b39ddb'
  }
}

/** A tool category's hue in the current scheme; it always sits beside a glyph or a count. */
export function mobileNativeChatToolCategoryColor(
  category: NativeChatToolCategory,
  scheme: MobileColorScheme
): string {
  return TOOL_COLORS[scheme][category]
}
