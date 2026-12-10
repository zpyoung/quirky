// What a pasted Add source names: a URL, a start command, an `mcpServers` JSON block (or one entry
// of it), or `claude mcp add` / `claude mcp add-json` / `codex mcp add` lines.
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { extractLeadingEnvAssignments } from '../command-environment'
import { tokenizeCustomCommandTemplate } from '../commit-message-prompt'
import { McpAddCommandError, mcpAddCommandKind, parseMcpAddCommand } from './mcp-add-command-paste'
import {
  agentMcpConfigEntry,
  McpServerConfigSchema,
  mcpServerInputOf,
  type AgentMcpConfigEntry,
  type McpServerConfig
} from './mcp-server-config'
import { mcpServerInputError, mcpServerNameFrom } from './mcp-servers'

function parseSingleSource(text: string): McpServerConfig {
  const name = mcpServerNameFrom(text)
  if (/^https?:|^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const result = McpServerConfigSchema.safeParse({ name, url: text })
    if (!result.success) {
      throw new Error('Use an HTTP or HTTPS URL without embedded credentials.')
    }
    return result.data
  }
  const parsed = tokenizeCustomCommandTemplate(text, 'escape')
  if (!parsed.ok || parsed.spans.some((span) => span.divergesFromShell) || /[\r\n]/.test(text)) {
    throw new Error(
      'Use a single start command with balanced quotes, or enter the details manually. Shell expressions are not supported.'
    )
  }
  const {
    env,
    rest: [command, ...args]
  } = extractLeadingEnvAssignments(parsed.tokens)
  const config: McpServerConfig = {
    name: mcpServerNameFrom([command, ...args].join(' ')),
    command: command ?? '',
    args,
    ...(env ? { env } : {})
  }
  const error = mcpServerInputError(mcpServerInputOf(config))
  if (error) {
    throw new Error(error)
  }
  return config
}

function pastedConfigServers(text: string): AgentMcpConfigEntry[] | null {
  const errors: ParseError[] = []
  // A copied `"name": {…}` fragment is the inside of an mcpServers block.
  const raw: unknown = parseJsonc(text.startsWith('"') ? `{${text}}` : text, errors, {
    allowTrailingComma: true
  })
  if (errors.length > 0 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const root = Object.fromEntries(Object.entries(raw))
  const block = root.mcpServers ?? root.servers
  const read = (entries: Record<string, unknown>): AgentMcpConfigEntry[] =>
    Object.entries(entries).flatMap(([name, entry]) => {
      const one = agentMcpConfigEntry(name, entry, 'mcp-json')
      return one ? [one] : []
    })
  if (block !== undefined) {
    if (typeof block !== 'object' || block === null || Array.isArray(block)) {
      return null
    }
    return read(Object.fromEntries(Object.entries(block)))
  }
  const single = agentMcpConfigEntry('', root, 'mcp-json')
  return single ? [single] : read(root)
}

/** A `$NAME` the shell would fill in: anywhere outside single quotes, respecting double quotes and escapes. */
function expandsVariable(line: string): boolean {
  let quote: "'" | '"' | null = null
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quote === "'") {
      if (char === "'") {
        quote = null
      }
      continue
    }
    if (char === '\\' && index + 1 < line.length) {
      if (quote === null || '$`"\\'.includes(line[index + 1]!)) {
        index += 1
        continue
      }
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null
      } else if (char === '$' && /[A-Za-z_]/.test(line[index + 1] ?? '')) {
        return true
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
    } else if (char === '$' && /[A-Za-z_]/.test(line[index + 1] ?? '')) {
      return true
    }
  }
  return false
}

/**
 * The pasted lines with each trailing-backslash continuation joined where a POSIX shell joins it:
 * not after an escaping backslash, inside single quotes or on a whole-line `#` comment.
 */
function joinLineContinuations(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const joined: string[] = []
  let pending = ''
  let quote: "'" | '"' | null = null
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]!
    if (pending === '' && line.trim().startsWith('#')) {
      joined.push(line)
      continue
    }
    let continues = false
    if (line.endsWith('\\')) {
      for (let index = 0; index < line.length; index++) {
        const char = line[index]
        if (quote === "'") {
          if (char === "'") {
            quote = null
          }
        } else if (char === '\\') {
          if (index === line.length - 1) {
            continues = lines[lineIndex + 1] !== undefined
          } else {
            index += 1
          }
        } else if (char === quote) {
          quote = null
        } else if (quote === null && (char === "'" || char === '"')) {
          quote = char
        }
      }
    }
    if (continues) {
      pending += line.slice(0, -1)
      continue
    }
    joined.push(pending + line)
    pending = ''
    quote = null
  }
  return joined
}

function pastedLineServer(line: string): McpServerConfig {
  const parsed = tokenizeCustomCommandTemplate(line, 'escape')
  const kind = parsed.ok ? mcpAddCommandKind(parsed.tokens) : null
  if (!parsed.ok || kind === null) {
    return parseSingleSource(line)
  }
  if (parsed.spans.some((span) => span.divergesFromShell) || expandsVariable(line)) {
    throw new Error(
      'Put the values themselves in the mcp add command: Quirky can’t fill in $VARIABLES or other shell expressions.'
    )
  }
  try {
    return parseMcpAddCommand(parsed.tokens).server
  } catch (error) {
    if (error instanceof McpAddCommandError && error.reason === 'unsupported') {
      throw new Error(
        'Quirky can’t add this server as written: it uses SSE, its own OAuth client, or a value read from the environment.'
      )
    }
    throw new Error('Check the mcp add command: a name and a URL or command.')
  }
}

/**
 * The servers a paste names. Later servers with a name already taken replace the earlier one.
 * Throws, in English, when it names none.
 */
export function parseMcpServersPaste(source: string): McpServerConfig[] {
  const text = source.trim()
  let servers: McpServerConfig[]
  if (text.startsWith('{') || /^"[^"\\]*"\s*:/.test(text)) {
    const read = pastedConfigServers(text)
    if (read === null) {
      throw new Error('Check the pasted JSON: it doesn’t parse.')
    }
    servers = read.map((entry) => entry.server)
  } else {
    servers = joinLineContinuations(text)
      .map((line) => line.trim().replace(/^\$\s+/, ''))
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map(pastedLineServer)
  }
  const byName = new Map(servers.map((server) => [server.name, server]))
  if (byName.size === 0) {
    throw new Error(
      'Quirky found no server it can add. SSE servers, servers with their own OAuth client or tool filters, and values read from the environment (${VAR}) aren’t supported.'
    )
  }
  return [...byName.values()]
}
