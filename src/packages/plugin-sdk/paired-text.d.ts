/** Replaces each host file path in the text with `[redacted-path]`. Web addresses stay. */
export function withoutHostPaths(text: string): string

/** Does the same for every string in an answer to a paired device. Property names stay. */
export function forPairedDevice(value: unknown): unknown
