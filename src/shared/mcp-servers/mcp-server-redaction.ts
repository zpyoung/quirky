// Keys and tokens a server's URL or arguments carry. The host list seals such a target and shows
// only a redacted copy, so the value never reaches a client's list, an agent's argv or scrollback.
import { SENSITIVE_ENV_KEY_PATTERN, SENSITIVE_ENV_VALUE_PATTERN } from '../mcp-server-inspection'

export const MCP_REDACTED_VALUE = '********'

const SENSITIVE_QUERY_PARAM = /^(key|apikey|access[_-]?key|sig|signature|code)$/i
const SENSITIVE_FLAG = /(key|token|secret|password|credential|auth|bearer|cookie|session)/i

const sensitiveName = (name: string): boolean =>
  SENSITIVE_ENV_KEY_PATTERN.test(name) || SENSITIVE_QUERY_PARAM.test(name)

/** `url` with the values of key-like query parameters, and token-shaped values, redacted. */
export function redactMcpUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  let changed = false
  // Copied first: setting a parameter while iterating the live list would skip entries.
  const params = Array.from(parsed.searchParams.entries())
  for (const [name, value] of params) {
    if (value && (sensitiveName(name) || SENSITIVE_ENV_VALUE_PATTERN.test(value))) {
      parsed.searchParams.set(name, MCP_REDACTED_VALUE)
      changed = true
    }
  }
  if (SENSITIVE_ENV_VALUE_PATTERN.test(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(
      new RegExp(SENSITIVE_ENV_VALUE_PATTERN.source, 'g'),
      MCP_REDACTED_VALUE
    )
    changed = true
  }
  return changed ? parsed.toString() : url
}

/** `args` with the value after a key-like flag (`--token x`, `--api-key=x`) and token-shaped values redacted. */
export function redactMcpArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    const eq = arg.indexOf('=')
    if (arg.startsWith('-') && eq > 0 && SENSITIVE_FLAG.test(arg.slice(0, eq))) {
      return `${arg.slice(0, eq + 1)}${MCP_REDACTED_VALUE}`
    }
    const previous = args[index - 1]
    if (
      (previous !== undefined &&
        previous.startsWith('-') &&
        !previous.includes('=') &&
        SENSITIVE_FLAG.test(previous) &&
        !arg.startsWith('-')) ||
      SENSITIVE_ENV_VALUE_PATTERN.test(arg)
    ) {
      return MCP_REDACTED_VALUE
    }
    return arg
  })
}

/** The URL or command line as clients may see it. */
export function redactedMcpServerDetail(
  server: { url: string } | { command: string; args: readonly string[] }
): string {
  return 'url' in server
    ? redactMcpUrl(server.url)
    : [server.command, ...redactMcpArgs(server.args)].join(' ')
}
