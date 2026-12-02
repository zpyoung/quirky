import { createContext, type ReactNode } from 'react'
import type { MobileNativeChatSkillFileSheetProps } from './MobileNativeChatSkillFileSheet'

export type MobileNativeChatSkillFileSheetRender = (
  props: MobileNativeChatSkillFileSheetProps
) => ReactNode

/**
 * How this transcript opens a Used skill row's SKILL.md, or null where it cannot. Rows read only
 * this, so the message graph never imports the safe-area module the sheet's Modal needs.
 */
export const MobileNativeChatSkillFileSheetContext =
  createContext<MobileNativeChatSkillFileSheetRender | null>(null)
