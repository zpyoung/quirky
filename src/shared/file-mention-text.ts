// How a file stands in a message's text: `@<path>`, or `@"<path>"` with `\` and `"` escaped when the
// path has whitespace or starts with a quote.

/** The pattern of one mention, for a larger one. It has two groups, which `mentionedPath` reads. */
export const FILE_MENTION = '@"((?:[^"\\\\]|\\\\.)+)"|@(\\S+)'

export const fileMentionText = (path: string): string =>
  /\s/.test(path) || path.startsWith('"') ? `@"${path.replace(/[\\"]/g, '\\$&')}"` : `@${path}`

export const mentionedPath = (
  quoted: string | undefined,
  bare: string | undefined
): string | undefined => (quoted === undefined ? bare : quoted.replace(/\\(.)/g, '$1'))
