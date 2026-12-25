// Puts the sealed keys back into a server's edited URL or arguments, where the editor left them as asterisks.
import { MCP_REDACTED_VALUE } from '../../shared/mcp-servers/mcp-server-redaction'

/** What a redacted argument stands for: `--flag=********` itself, or the value of the flag before it. */
function redactedSlot(args: readonly string[], index: number): string {
  const previous = args[index - 1]
  const flag =
    args[index] === MCP_REDACTED_VALUE && previous?.startsWith('-') && !previous.includes('=')
      ? previous
      : null
  return JSON.stringify([flag, args[index]])
}

/** Null when some asterisks don't stand for exactly one saved argument. */
export function restoreRedactedMcpArgs(
  edited: readonly string[],
  shown: readonly string[],
  real: readonly string[]
): string[] | null {
  const restored: string[] = []
  for (const [index, arg] of edited.entries()) {
    if (!arg.includes(MCP_REDACTED_VALUE)) {
      restored.push(arg)
      continue
    }
    const slot = redactedSlot(edited, index)
    const [saved, ...others] = real.filter((_, at) => redactedSlot(shown, at) === slot)
    if (saved === undefined || others.length > 0) {
      return null
    }
    restored.push(saved)
  }
  return restored
}

/** Null when some asterisks don't stand for one saved value, or the URL moved to another origin. */
export function restoreRedactedMcpUrl(edited: string, shown: string, real: string): string | null {
  const url = new URL(edited)
  const saved = new URL(real)
  if (url.origin !== saved.origin) {
    return null
  }
  for (const name of new Set(url.searchParams.keys())) {
    const typed = url.searchParams.getAll(name)
    const [value, ...others] = saved.searchParams.getAll(name)
    if (
      typed.length === 1 &&
      typed[0] === MCP_REDACTED_VALUE &&
      value !== undefined &&
      others.length === 0
    ) {
      url.searchParams.set(name, value)
    }
  }
  if (url.pathname === new URL(shown).pathname) {
    url.pathname = saved.pathname
  }
  const restored = url.toString()
  return restored.includes(MCP_REDACTED_VALUE) ? null : restored
}
