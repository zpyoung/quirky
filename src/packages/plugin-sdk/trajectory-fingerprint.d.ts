import type { TrajectoryUnknown } from './trajectory.js'

/** A keyed SHA-256 of `value` in lowercase hex. Without the project's key it can't be guessed from
 *  a likely value, or matched with another project's. `kind` keeps two uses of one value apart. */
export function trajectoryFingerprint(key: string, kind: string, value: string): string

/** The plain SHA-256 of `text`, for comparing it with a digest you hold. Anyone can guess a short text
 *  from it, so fingerprint it before you send it. */
export function textDigest(text: string): string

/** A provider's call ID as a trace shows it, so a host can find the call in its own records. */
export function trajectoryCallDigest(key: string, callId: string): string

/** Says which key a fingerprint was made with, and nothing about the key itself. */
export function trajectoryKeyDigest(key: string): string

/** A file as an edit names it, whichever way its path was written. Inside `folder`, the project's, it
 *  is the same in every copy of the project. */
export function trajectoryFileFingerprint(key: string, folder: string, file: string): string

/** A fingerprint of a tool call's input, whatever the order of its keys. An input too large to read
 *  without holding the agent up, or one that isn't JSON, is an explicit unknown. */
export function trajectoryInputFingerprint(key: string, input: unknown): string | TrajectoryUnknown
