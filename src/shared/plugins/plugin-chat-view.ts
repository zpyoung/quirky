/** What the plugin build, the host and the window agree on about plugin chat views. */

import { z } from 'zod'
import type { ApprovedPluginView } from './plugin-approval'

/** The kit majors this Quirky can run a view against. A second major is added here, beside the first. */
export const PLUGIN_CHAT_VIEW_KIT_MAJORS: readonly number[] = [1]

/** Serves an approved view's files as `<scheme>://<content hash>/<percent-encoded path>`. */
export const PLUGIN_VIEW_SCHEME = 'quirky-plugin-view'

/** The global a built view reads the modules Quirky supplies from. */
export const CHAT_VIEW_KIT_GLOBAL = '__quirkyChatViewKit1'

/** The kit itself, whose parts can differ from one Quirky to the next. */
export const CHAT_VIEW_KIT_PACKAGE = '@quirky/plugin-sdk/chat-view'

/** The imports a view leaves to Quirky; a browser can't resolve these names itself. */
export const CHAT_VIEW_KIT_MODULE_IDS = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  CHAT_VIEW_KIT_PACKAGE
] as const

/** Written beside a view's entry: the sorted `module#name` strings the view imports. */
export const CHAT_VIEW_REQUIRES_FILE = 'chat-view.requires.json'

// The names React 18 and 19 give the internals every bundled copy of it carries.
export const REACT_INTERNALS_MARKERS = [
  '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED',
  '__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE'
]

export type PluginChatViewUnavailableReason =
  | 'plugin-off'
  | 'pending'
  | 'declined'
  | 'changed'
  | 'contract-unsupported'
  | 'bundled-react'
  | 'files-missing'
  | 'froze'
  | 'crashed-window'
  /** Only the window says this one, when it can't read the list again. */
  | 'unchecked'

/** One chat view a plugin on this computer declares, and whether the window may load it. */
export type PluginChatViewListEntry = {
  /** `<grantKey>/<viewId>`, as `chatViewByAgent` and `pluginViewsOff` name it. */
  viewKey: string
  pluginKey: string
  pluginName: string
  viewId: string
  title: string
  /** Agent ids this view draws unless the person chose another. */
  defaultFor: readonly string[]
} & (
  | { state: 'ready'; kitMajor: number; view: ApprovedPluginView }
  | { state: 'unavailable'; reason: PluginChatViewUnavailableReason }
)

/** A view the window has mounted, as main needs it to turn the view off after a freeze. */
export const pluginChatViewMountSchema = z.strictObject({
  viewKey: z.string().min(1).max(512),
  fingerprint: z.string().min(1).max(256)
})

export const pluginChatViewMountsSchema = z.array(pluginChatViewMountSchema).max(64)

export type PluginChatViewMount = z.infer<typeof pluginChatViewMountSchema>
