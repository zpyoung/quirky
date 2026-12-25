import { z } from 'zod'
import { looksLikeCredential } from '../credential-like-text'
import { stripTerminalControl } from '../terminal-control-stripping'
import { snapshotWorkspaceId } from './execution-snapshots'
import { workflowKey } from './workflow-key'
import { projectScope } from './project-catalog'

/** Plugins compare this before they read a draft. Any change to an existing field raises it. */
export const CAPTURE_DRAFT_VERSION = 1

/** The route a plugin provides so that one of its records can be saved from its own panel. */
export const CAPTURE_ROUTE = { name: 'captures.resolve', version: 1 } as const

export const isCaptureRoute = ({ name, version }: { name: string; version: number }): boolean =>
  name === CAPTURE_ROUTE.name && version === CAPTURE_ROUTE.version

export const CAPTURE_LIMITS = { title: 200, excerpt: 2000, offeredText: 200_000 } as const

const captureId = z.uuid()
const title = z.string().trim().min(1).max(CAPTURE_LIMITS.title)
const recordId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)

/** What another plugin calls one of its own records. The host adds which plugin that is. */
export const captureRecordName = z.strictObject({
  type: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  id: recordId,
  revision: recordId.optional()
})
export type CaptureRecordName = z.infer<typeof captureRecordName>

export const captureRecord = captureRecordName.extend({
  kind: z.literal('record'),
  pluginKey: workflowKey
})
export type CaptureRecord = z.infer<typeof captureRecord>

/** A message of a chat, or a card its workflow drew, such as a decision. */
export const chatPart = z.strictObject({ kind: z.enum(['message', 'card']), id: recordId })
export type ChatPart = z.infer<typeof chatPart>

/** What the user pointed at, as the app window tells it to the host. */
const offeredSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), url: z.string().min(1).max(8192) }),
  z.strictObject({
    kind: z.literal('chat'),
    sessionId: z.string().min(1).max(256),
    part: chatPart
  }),
  z.strictObject({ kind: z.literal('terminal') }),
  z.strictObject({
    kind: z.literal('artifact'),
    entry: z.string().min(1).max(1024),
    revision: z.string().min(1).max(256)
  }),
  /** A plugin's record that the app itself shows, such as a view the owner saved. */
  captureRecord
])
export const captureOffer = z.strictObject({
  title: z.string().max(CAPTURE_LIMITS.offeredText),
  /** Where it was shown. A page or an artifact can be saved without one. */
  workspaceId: snapshotWorkspaceId.optional(),
  source: offeredSource,
  /** Only what the user selected. */
  text: z.string().max(CAPTURE_LIMITS.offeredText).optional()
})
export type CaptureOffer = z.infer<typeof captureOffer>

/** What a panel offers. Its plugin confirms the record when it is saved. */
export const panelCaptureOffer = z.strictObject({
  projectKey: projectScope,
  title: z.string().max(CAPTURE_LIMITS.offeredText),
  record: captureRecordName
})
export type PanelCaptureOffer = z.infer<typeof panelCaptureOffer>

/** What a chat or an artifact is on its host. A plugin only ever holds its sealed form. */
export const captureOrigin = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('chat'), sessionId: z.string(), part: chatPart }),
  z.strictObject({ kind: z.literal('artifact'), entry: z.string(), revision: z.string() })
])
export type CaptureOrigin = z.infer<typeof captureOrigin>

/** What the app's window opens. An artifact is shown in Finder instead. */
export type CaptureWindowTarget =
  | (Extract<CaptureOrigin, { kind: 'chat' }> & { workspaceId: string })
  | (CaptureRecord & { projectKey: string })

export const captureDraft = z.strictObject({
  version: z.literal(CAPTURE_DRAFT_VERSION),
  captureId,
  /** The only project it can be saved to, or null when any approved one will do. */
  projectKey: projectScope.nullable(),
  /** The project it was shown in, when the plugin can use it. */
  suggestedProjectKey: projectScope.nullable(),
  title,
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('page'), url: z.string().min(1).max(8192) }),
    z.strictObject({ kind: z.literal('chat') }),
    /** Nothing leads back to terminal output, so only its text can be kept. */
    z.strictObject({ kind: z.literal('terminal') }),
    z.strictObject({ kind: z.literal('artifact'), expiresAt: z.number().nullable() }),
    captureRecord
  ]),
  /** Plain text. Keeping it is the user's own decision, apart from saving the reference. */
  excerpt: z
    .strictObject({ text: z.string().min(1).max(CAPTURE_LIMITS.excerpt), shortened: z.boolean() })
    .nullable()
})
export type CaptureDraft = z.infer<typeof captureDraft>

/** Leads back to a chat or an artifact. Only the host that sealed it can tell which. */
const captureHandle = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(8192)

const one = { projectKey: projectScope, captureId }
export const captureReadParams = z.strictObject(one)
export const captureReadResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), draft: captureDraft }),
  z.strictObject({ status: z.literal('gone') })
])
export const captureConfirmParams = z.strictObject(one)
export const captureConfirmResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    draft: captureDraft,
    /** Set for a chat or an artifact. The same source always gets the same one. */
    handle: captureHandle.nullable()
  }),
  z.strictObject({
    /** `gone` is the draft itself. The others are about what it came from. */
    status: z.enum(['gone', 'other_project', 'source_missing', 'source_changed'])
  })
])
export const captureOpenParams = z.strictObject({
  projectKey: projectScope,
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('handle'), handle: captureHandle }),
    captureRecord
  ])
})
export const captureOpenResult = z.strictObject({
  result: z.enum(['opened', 'missing', 'changed', 'unavailable'])
})
export type CaptureConfirmResult = z.infer<typeof captureConfirmResult>
export type CaptureOpenResult = z.infer<typeof captureOpenResult>['result']

/** Stands in for a tab, which is removed along with the other control characters. */
const TAB = '\ue000'
const HIDING_CHARACTERS = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g

/** Text the way it would read on paper: no escape sequences, and nothing that reorders or hides it. */
export function plainCaptureText(text: string): string {
  return stripTerminalControl(text.replace(/\r\n?/g, '\n').replace(/\t/g, TAB))
    .replaceAll(TAB, '\t')
    .replace(HIDING_CHARACTERS, '')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/^\n+/, '')
    .trimEnd()
}

/** Checked before it is shortened, so a key can't be cut to a length the check misses. */
export const captureHoldsCredential = (offered: string | undefined): boolean =>
  looksLikeCredential(plainCaptureText(offered ?? ''))

/** Null when there is nothing to read, or when it looks like it holds a password or key. */
export function captureExcerpt(offered: string | undefined): CaptureDraft['excerpt'] {
  if (captureHoldsCredential(offered)) {
    return null
  }
  const text = plainCaptureText(offered ?? '')
  const kept = text
    .slice(0, CAPTURE_LIMITS.excerpt)
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd()
  return kept ? { text: kept, shortened: kept.length < text.length } : null
}

export function captureTitle(offered: string, fallback: string): string {
  const line = plainCaptureText(offered)
    .split('\n')
    .find((text) => text.trim())
  return (line === undefined || looksLikeCredential(line) ? fallback : line)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CAPTURE_LIMITS.title)
    .trim()
}

/** Null unless it is a web address. Any user name or password in it is dropped. */
export function capturePageAddress(address: string): string | null {
  if (!URL.canParse(address)) {
    return null
  }
  const url = new URL(address)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null
  }
  url.username = ''
  url.password = ''
  return url.href
}
