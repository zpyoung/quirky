import { createScanner, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { isDeepStrictEqual } from 'node:util'
import { parseTomlKeyPath, parseTomlTableHeaderPath } from '../codex/config-toml-key-path'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../codex/config-toml-line-scan'

function namedProperties(node: Node | undefined, name: string): Node[] {
  return node?.type === 'object'
    ? (node.children ?? []).filter((property) => property.children?.[0]?.value === name)
    : []
}

/** Remove only the active definition. A duplicate server would become active, so leave both alone. */
export function removeJsonMcpServer(
  source: string,
  parentPath: readonly string[],
  name: string
): string | null {
  const errors: ParseError[] = []
  let parent = parseTree(source, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    return null
  }
  for (const segment of parentPath) {
    parent = namedProperties(parent, segment).at(-1)?.children?.[1]
  }
  const matching = namedProperties(parent, name)
  if (matching.length !== 1 || !parent?.children) {
    return null
  }
  const property = matching[0]!
  const index = parent.children.indexOf(property)
  const next = parent.children[index + 1]
  const previous = parent.children[index - 1]
  const end = property.offset + property.length
  const scanner = createScanner(source, true)
  scanner.setPosition(end)
  scanner.scan()
  let comma: number | null = null
  if (
    source[scanner.getTokenOffset()] === ',' &&
    (!next || scanner.getTokenOffset() < next.offset)
  ) {
    comma = scanner.getTokenOffset()
  } else if (previous) {
    scanner.setPosition(previous.offset + previous.length)
    scanner.scan()
    if (source[scanner.getTokenOffset()] === ',') {
      comma = scanner.getTokenOffset()
    }
  }
  // Splice the comma separately so intervening comments survive.
  const without = source.slice(0, property.offset) + source.slice(end)
  if (comma === null) {
    return without
  }
  const offset = comma >= end ? comma - property.length : comma
  return without.slice(0, offset) + without.slice(offset + 1)
}

/** Remove a Codex MCP table or its dotted assignments without serializing unrelated TOML. */
export function removeTomlMcpServer(source: string, name: string): string | null {
  try {
    const expected = parseToml(source)
    const servers = expected.mcp_servers
    if (!servers || typeof servers !== 'object' || Array.isArray(servers) || !(name in servers)) {
      return null
    }
    if (!Reflect.deleteProperty(servers, name)) {
      return null
    }
    const lines = source.split('\n')
    const kept: string[] = []
    let path: string[] = []
    let dropping = false
    let scan = createTomlLineScanState()
    for (const line of lines) {
      if (isTomlStructuralLine(scan)) {
        const header = getTomlTableHeader(line)
        if (header) {
          path = parseTomlTableHeaderPath(header)?.segments ?? []
          dropping = path[0] === 'mcp_servers' && path[1] === name
        } else {
          const key = parseTomlKeyPath(line)
          if (key && line[key.end] === '=') {
            const absolute = [...path, ...key.segments]
            dropping = absolute[0] === 'mcp_servers' && absolute[1] === name
          }
        }
      }
      const structural = isTomlStructuralLine(scan)
      scan = updateTomlLineScanState(scan, line)
      if (!dropping || (structural && /^\s*(?:#|$)/.test(line))) {
        kept.push(line)
      }
    }
    const result = kept.join('\n')
    const observed = parseToml(result)
    if (Object.keys(servers).length === 0 && observed.mcp_servers === undefined) {
      delete expected.mcp_servers
    }
    // An unfamiliar spelling is not a safe target until the parsed remainder proves the edit.
    return isDeepStrictEqual(expected, observed) ? result : null
  } catch {
    return null
  }
}
