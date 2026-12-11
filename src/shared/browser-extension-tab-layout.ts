import { z } from 'zod'

export const BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL = 'browser:extension-tab-layout'
export const BROWSER_EXTENSION_TAB_MUTATION_CHANNEL = 'browser:extension-tab-mutation'
export const BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL = 'browser:extension-tab-mutation-reply'
export const BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL = 'browser:extension-tab-mutation-admit'

const identity = z.string().min(1).max(256)
export const browserExtensionTabLayout = z
  .array(
    z.strictObject({
      pageId: identity,
      worktreeId: identity,
      groupId: identity,
      workspaceId: identity,
      movable: z.boolean()
    })
  )
  .max(4096)
export type BrowserExtensionTabLayout = z.infer<typeof browserExtensionTabLayout>
export type BrowserExtensionTabRow = BrowserExtensionTabLayout[number]

export type BrowserExtensionTabMutationTarget = { pageId: string; guestId: number }
export type BrowserExtensionTabMutation = {
  requestId: string
  expiresAt: number
} & (
  | {
      kind: 'move'
      sources: BrowserExtensionTabMutationTarget[]
      beforePageId: string | null
      expectedPages: string[]
    }
  | { kind: 'discard'; target: BrowserExtensionTabMutationTarget }
)

export type BrowserExtensionTabMutationReply = {
  requestId: string
  applied: boolean
}
