import { createElement } from 'react'
import type { MarkdownExpandableRender } from '../components/mobile-markdown-blocks'
import type { MobileMarkdownFullSize as MobileMarkdownFullSizeComponent } from '../components/MobileMarkdownFullSize'
import { MobileNativeChatSkillFileSheet } from './MobileNativeChatSkillFileSheet'
import type { MobileNativeChatSkillFileSheetRender } from './mobile-native-chat-skill-file-sheet-context'

export const renderSkillFileSheet: MobileNativeChatSkillFileSheetRender = (props) =>
  createElement(MobileNativeChatSkillFileSheet, props)

/** Chat prose owns full-size expansion here: code, diagrams and tables open in the modal sheet.
 *  The sheet leaf loads only when a block actually renders expandable, so importing this
 *  overlay never executes its safe-area/clipboard chain. */
export const renderChatExpandable: MarkdownExpandableRender = (args) => {
  // SAFETY: Metro require() returns the module untyped; the type-only import pins its shape.
  const { MobileMarkdownFullSize } = require('../components/MobileMarkdownFullSize') as {
    MobileMarkdownFullSize: typeof MobileMarkdownFullSizeComponent
  }
  return createElement(MobileMarkdownFullSize, args)
}
