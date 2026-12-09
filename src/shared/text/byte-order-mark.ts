// A charCode check, not a regex literal: bundlers emit that as a raw BOM, which the daemon bundle rejects.
export function withoutByteOrderMark(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}
