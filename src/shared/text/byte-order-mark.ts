// A charCode check, not a regex literal: bundlers emit that as a raw BOM, which the daemon bundle rejects.
export function withoutByteOrderMark(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}

/** Editors keep a leading mark out of the text they return, so put back the one `source` has. */
export function withByteOrderMarkOf(source: string, content: string): string {
  return source.charCodeAt(0) === 0xfeff
    ? source.slice(0, 1) + withoutByteOrderMark(content)
    : content
}
