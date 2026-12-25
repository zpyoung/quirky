import { z } from 'zod'
import { redactKagiSessionToken } from '../browser-url'
import { snapshotWorkspaceId } from './execution-snapshots'
import { fileReference } from './file-references'
import { projectScope } from './project-catalog'

export const WORKSPACE_TABS_LIMITS = { items: 20, url: 8192, title: 200 } as const

/** The plugin's own name for one tab. The host gives the same tab for it, also after a restart. */
const operationId = z.string().regex(/^[A-Za-z0-9_:-]{8,100}$/)
const scope = { projectKey: projectScope, workspaceId: snapshotWorkspaceId }

const pageUrl = z
  .string()
  .max(WORKSPACE_TABS_LIMITS.url)
  .refine((value) => {
    if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
      return false
    }
    const { username, password } = new URL(value)
    return !username && !password && redactKagiSessionToken(value) === value
  }, 'not an http address without credentials')

const file = z.strictObject({ kind: z.literal('file'), reference: fileReference })
const page = z.strictObject({ kind: z.literal('page'), url: pageUrl })
const terminal = z.strictObject({ kind: z.literal('terminal') })

export const workspaceTabsFindParams = z.strictObject({
  ...scope,
  items: z
    .array(
      z.strictObject({
        item: z.discriminatedUnion('kind', [file, page, terminal]),
        /** Also looks for the tab this operation made, whatever it shows now. */
        operationId: operationId.optional()
      })
    )
    .max(WORKSPACE_TABS_LIMITS.items)
})
/** One answer for each item, in the same order. */
export const workspaceTabsFindResult = z.strictObject({
  /** The workspace was never shown, so opening something would skip its default tabs. */
  neverOpened: z.boolean(),
  items: z
    .array(
      z.strictObject({
        /**
         * `closed` is only for a terminal: it was closed, or the host can't rule that out.
         * `unknown`: the same operation still runs, or no window answered.
         */
        state: z.enum(['open', 'closed', 'absent', 'unknown']),
        /** The operation's own tab is there, but shows something else now. */
        elsewhere: z.literal(true).optional(),
        /** It isn't open, and this host has no window to open it in. */
        reason: z.literal('no_window').optional()
      })
    )
    .max(WORKSPACE_TABS_LIMITS.items)
})

const unavailable = z.strictObject({
  status: z.literal('unavailable'),
  reason: z.enum([
    'remote',
    'offline',
    'missing',
    'ambiguous',
    'replaced',
    'outside',
    'no_window',
    'no_answer',
    'never_opened',
    /** Another Quirky keeps the tabs of this workspace. */
    'not_owned'
  ])
})

export const workspaceTabsOpenParams = z.strictObject({
  ...scope,
  operationId,
  item: z.discriminatedUnion('kind', [file, page])
})
export const workspaceTabsOpenResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.enum(['reused', 'opened']),
    elsewhere: z.literal(true).optional()
  }),
  unavailable
])

export const workspaceTabsStartTerminalParams = z.strictObject({
  ...scope,
  operationId,
  title: z.string().trim().min(1).max(WORKSPACE_TABS_LIMITS.title)
})
export const workspaceTabsStartTerminalResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['started', 'exists', 'closed']) }),
  unavailable
])

export type WorkspaceTabState = z.infer<typeof workspaceTabsFindResult>['items'][number]
export type WorkspaceTabUnavailable = z.infer<typeof unavailable>
export type WorkspaceTabsFindResult = z.infer<typeof workspaceTabsFindResult>
export type WorkspaceTabsOpenResult = z.infer<typeof workspaceTabsOpenResult>
export type WorkspaceTabsStartTerminalResult = z.infer<typeof workspaceTabsStartTerminalResult>
