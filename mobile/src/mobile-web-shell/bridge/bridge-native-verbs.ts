import { z } from 'zod'
import {
  audioReadParamsSchema,
  audioReadResultSchema,
  audioStartParamsSchema,
  audioStartResultSchema,
  audioStopParamsSchema,
  audioStopResultSchema
} from './bridge-audio-verbs'
import { BRIDGE_SPEECH_VERB, speechParamsSchema, speechResultSchema } from './bridge-speech-verbs'
import {
  mediaPickParamsSchema,
  mediaPickResultSchema,
  mediaReadParamsSchema,
  mediaReadResultSchema,
  mediaReleaseParamsSchema,
  mediaReleaseResultSchema,
  mediaNameParamsSchema,
  mediaNameResultSchema
} from './bridge-media-verbs'
import { PAGE_STORAGE_MAX_KEY_CHARS } from '../page-storage-keys'
import { BRIDGE_EXTERNAL_LINK_GRANT } from './bridge-frame-fields'
import { BRIDGE_MAX_EXTERNAL_LINK_CHARS } from './bridge-caps'
import {
  mobileFileMediaMime,
  mobileOfficeDocumentMime,
  PDF_MIME_TYPE
} from '../../files/mobile-file-media'
import {
  BRIDGE_DEVICE_ROW_VERB,
  deviceRowParamsSchema,
  deviceRowReadSchema,
  deviceRowWriteSchema
} from './bridge-device-row'

/**
 * The shell-answered request seam: what a `native.` method is, and every verb there is.
 *
 * A page `request` whose method starts with this prefix is answered by the host and never reaches
 * the desktop. That fence is the load-bearing one. The desktop would refuse the method too — it is
 * absent from `MOBILE_RPC_METHOD_ALLOWLIST`, which answers `forbidden` for anything unlisted — but
 * that only applies to a request that got as far as a paired desktop, and depends on its version.
 * The point of the prefix is that the request never leaves the phone, so neither matters.
 *
 * Replies ride the existing `reply` and `error` frames and count against the same in-flight cap as
 * a forwarded request. They carry **no `_meta`**: `isRpcResponse` does not require it on either
 * arm, and no runtime produced these, so a page reader must not depend on one being there.
 *
 * Adding a verb is a row here plus a handler; it is never a new frame kind.
 */
export const BRIDGE_NATIVE_METHOD_PREFIX = 'native.'

/** Every verb this shell serves. The table below must cover exactly these, or it does not compile. */
export const BRIDGE_NATIVE_VERB_NAMES = [
  'native.clipboard.write',
  'native.clipboard.read',
  'native.link.open',
  'native.media.pick',
  'native.media.read',
  'native.media.release',
  'native.media.name',
  'native.audio.start',
  'native.audio.read',
  'native.audio.stop',
  BRIDGE_SPEECH_VERB,
  'native.storage.read',
  BRIDGE_DEVICE_ROW_VERB,
  'native.pdf.view',
  'native.file.handoff',
  'native.host.tool'
] as const

export type BridgeNativeVerb = (typeof BRIDGE_NATIVE_VERB_NAMES)[number]

/**
 * Text, and only text: an image on the pasteboard is `native.media.pick { source: 'clipboard' }`.
 *
 * The shape was broad on first addition so a later build could serve an image without a contract
 * change. That build is the media verbs, and it does not serve one the way this verb would have
 * had to — inline, against a 24 MiB base64 ceiling and an 8 MiB reply cap — so the image arm is
 * retired here rather than left standing as a refusal pointing at nothing.
 */
export const BRIDGE_CLIPBOARD_MIMES = ['text'] as const

export type BridgeClipboardMime = (typeof BRIDGE_CLIPBOARD_MIMES)[number]

const mimeSchema = z.enum(BRIDGE_CLIPBOARD_MIMES)

/**
 * One verb's wire contract. Params are read from the page and are attacker-shaped; results are the
 * shell's own and are declared so a handler cannot answer a shape the page will not parse.
 */
export type BridgeNativeVerbSpec = {
  params: z.ZodType
  result: z.ZodType
}

/**
 * No cap on the written text beyond the frame's own: a clipboard write is bounded by
 * `BRIDGE_MAX_MESSAGE_BYTES` like every other page frame, and a second bound here would refuse
 * what the transport already accepted. The read is bounded on the way out instead, by the reply
 * byte cap every forwarded reply gets.
 */
/** Exported concretely as well as through the table: a handler parses with the schema for the verb
 *  it is serving, so what it holds is typed without an assertion. The table's values are widened to
 *  `ZodType`, which is all the host needs to refuse params before it dispatches. */
// Strict, not stripping: `z.object` drops a key it does not know, so a call carrying one it thinks
// is meaningful would dispatch as if it had not. The page and the shell are separate builds, and a
// param the shell silently ignores is the shape of a verb that changed under a page.
export const clipboardWriteParamsSchema = z.strictObject({ mime: mimeSchema, value: z.string() })
export const clipboardReadParamsSchema = z.strictObject({ mime: mimeSchema })

export const clipboardWriteResultSchema = z.strictObject({ written: z.boolean() })

const placeName = z.string().min(1).max(256)

/** A plugin panel and what it opens with. The panel's host checks every name of it again. */
export const hostToolPanelSchema = z.strictObject({
  pluginKey: placeName,
  panelId: placeName,
  slotId: placeName,
  projectKey: z.string().min(1).max(4096),
  resourceId: placeName
})
export type MobileHostToolPanel = z.infer<typeof hostToolPanelSchema>

export const hostToolOpenParamsSchema = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('mcp') }),
  z.strictObject({ tool: z.literal('plugins'), panel: hostToolPanelSchema.optional() })
])
export type MobileHostToolOpen = z.infer<typeof hostToolOpenParamsSchema>
export type MobileHostTool = MobileHostToolOpen['tool']
export const hostToolOpenResultSchema = z.strictObject({ opened: z.literal(true) })
export const clipboardReadResultSchema = z.strictObject({ value: z.string() })

// A workspace key the host-area page opened in-page, read on demand rather than carried in `init`.
export const storageReadParamsSchema = z.strictObject({
  key: z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS)
})
export const storageReadResultSchema = z.strictObject({ value: z.string().nullable() })

export const linkOpenParamsSchema = z.strictObject({
  url: z.string().min(1).max(BRIDGE_MAX_EXTERNAL_LINK_CHARS)
})
export const linkOpenResultSchema = z.strictObject({ opened: z.boolean() })

// The shell downloads the file itself; page bytes would need staging verbs and exceed the frame cap.
// Bridge requests cannot be cancelled, so a preview the user left sends cancel; one verb keeps routes within the grant ceiling.
export const pdfViewParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().refine((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  z.strictObject({ action: z.literal('cancel') })
])
export const pdfViewResultSchema = z.strictObject({})

export type BridgePdfOpenParams = Omit<
  Extract<z.infer<typeof pdfViewParamsSchema>, { action: 'open' }>,
  'action'
>

export const fileHandoffParamsSchema = z
  .discriminatedUnion('action', [
    z.strictObject({
      action: z.enum(['open', 'share']),
      worktreeId: z.string().min(1),
      relativePath: z
        .string()
        .min(1)
        .refine(
          (path) =>
            !path.includes('\\') &&
            !path.includes('\0') &&
            path.split('/').every((part) => part && part !== '.' && part !== '..')
        ),
      executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
    }),
    z.strictObject({ action: z.literal('cancel') })
  ])
  .refine(
    (request) =>
      request.action !== 'open' || mobileOfficeDocumentMime(request.relativePath) !== null
  )

export type BridgeFileHandoffParams = Exclude<
  z.infer<typeof fileHandoffParamsSchema>,
  { action: 'cancel' }
>

export const BRIDGE_NATIVE_VERBS: Readonly<Record<BridgeNativeVerb, BridgeNativeVerbSpec>> = {
  'native.clipboard.write': {
    params: clipboardWriteParamsSchema,
    result: clipboardWriteResultSchema
  },
  'native.clipboard.read': {
    params: clipboardReadParamsSchema,
    result: clipboardReadResultSchema
  },
  'native.link.open': { params: linkOpenParamsSchema, result: linkOpenResultSchema },
  // The staged-handle trio. Their shapes live beside each other in `bridge-media-verbs.ts`: the
  // three are one contract, and a handle is meaningless without the verb that minted it.
  'native.media.pick': {
    params: mediaPickParamsSchema,
    result: mediaPickResultSchema
  },
  'native.media.read': {
    params: mediaReadParamsSchema,
    result: mediaReadResultSchema
  },
  'native.media.release': {
    params: mediaReleaseParamsSchema,
    result: mediaReleaseResultSchema
  },
  // Optional beside the trio: a page without it names a picked file from its mime.
  'native.media.name': {
    params: mediaNameParamsSchema,
    result: mediaNameResultSchema
  },
  // Dictation's capture. Their shapes live in `bridge-audio-verbs.ts` for the media trio's reason:
  // the pull, its ring and the tail the stop carries back are one contract.
  'native.audio.start': {
    params: audioStartParamsSchema,
    result: audioStartResultSchema
  },
  'native.audio.read': {
    params: audioReadParamsSchema,
    result: audioReadResultSchema
  },
  [BRIDGE_SPEECH_VERB]: {
    params: speechParamsSchema,
    result: speechResultSchema
  },
  'native.audio.stop': {
    params: audioStopParamsSchema,
    result: audioStopResultSchema
  },
  'native.storage.read': {
    params: storageReadParamsSchema,
    result: storageReadResultSchema
  },
  [BRIDGE_DEVICE_ROW_VERB]: {
    params: deviceRowParamsSchema,
    result: z.union([deviceRowReadSchema, deviceRowWriteSchema])
  },
  'native.pdf.view': {
    params: pdfViewParamsSchema,
    result: pdfViewResultSchema
  },
  'native.file.handoff': { params: fileHandoffParamsSchema, result: pdfViewResultSchema },
  'native.host.tool': { params: hostToolOpenParamsSchema, result: hostToolOpenResultSchema }
}

/** Whether a method the page named is one this seam answers rather than one the desktop serves. */
export function isBridgeNativeMethod(method: string): boolean {
  return method.startsWith(BRIDGE_NATIVE_METHOD_PREFIX)
}

/** The verb a `native.` method names, or null when this shell has no row for it. */
export function readBridgeNativeVerb(method: string): BridgeNativeVerb | null {
  return BRIDGE_NATIVE_VERB_NAMES.find((verb) => verb === method) ?? null
}

/** Why the seam would not serve a `native.` method. Each is a different fault, so each is named. */
export type BridgeNativeVerbRefusal = 'unknown-verb' | 'ungranted' | 'invalid-params'

/** The code each pre-dispatch refusal crosses under. One decision, one name, in one place. */
export const BRIDGE_NATIVE_VERB_REFUSAL_CODES = {
  'unknown-verb': 'native_verb_unknown',
  ungranted: 'native_verb_ungranted',
  'invalid-params': 'native_verb_params'
} as const

export type BridgeNativeVerbRead =
  | { ok: true; verb: BridgeNativeVerb; params: unknown }
  | { ok: false; refusal: BridgeNativeVerbRefusal; detail: string }

/**
 * The whole decision, as a function of what the page asked and what it was granted.
 *
 * Separate from the host so the `ungranted` arm can be exercised at all: every page is offered
 * every verb this build implements, so through a real host that arm is unreachable today, and it
 * is the whole point of the check the moment a grant is per-route.
 */
export function readBridgeNativeVerbCall(args: {
  method: string
  granted: readonly string[]
  params: unknown
}): BridgeNativeVerbRead {
  const verb = readBridgeNativeVerb(args.method)
  if (verb === null) {
    return {
      ok: false,
      refusal: 'unknown-verb',
      detail: `this build serves no verb named ${args.method}`
    }
  }
  if (!args.granted.includes(verb === 'native.link.open' ? BRIDGE_EXTERNAL_LINK_GRANT : verb)) {
    return { ok: false, refusal: 'ungranted', detail: `the page was not granted ${verb}` }
  }
  const read = BRIDGE_NATIVE_VERBS[verb].params.safeParse(args.params)
  if (!read.success) {
    return {
      ok: false,
      refusal: 'invalid-params',
      detail: `${verb} was called with params it does not take`
    }
  }
  return { ok: true, verb, params: read.data }
}
