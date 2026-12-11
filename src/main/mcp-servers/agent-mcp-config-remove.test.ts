import { parse as parseJsonc } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { expect, it } from 'vitest'
import { removeJsonMcpServer, removeTomlMcpServer } from './agent-mcp-config-remove'

it('moves out of the active JSONC table and preserves shadowed text and adjacent comments', () => {
  const source = `{
    "mcpServers": {"tools": {"command": "keep-shadowed-profile"}},
    // MCP overrides below
    "mcpServers": {
      "tools": {"command": "move"},
      // Keep this note with the other settings
      "other": {"command": "keep-active"},
    },
    "other": 2
  }`
  const next = removeJsonMcpServer(source, ['mcpServers'], 'tools')
  if (!next) {
    throw new Error('Expected a non-ambiguous move')
  }
  expect(next).toContain('"mcpServers": {"tools": {"command": "keep-shadowed-profile"}}')
  expect(next).toContain('// Keep this note with the other settings')
  expect(parseJsonc(next)).toEqual({ mcpServers: { other: { command: 'keep-active' } }, other: 2 })
})

it('does not activate a shadowed server with the same name when moving', () => {
  const source = '{"mcpServers":{"tools":{"command":"old"},"tools":{"command":"active"}}}'
  expect(removeJsonMcpServer(source, ['mcpServers'], 'tools')).toBeNull()
})

it('keeps unrelated and quoted TOML while removing a server and its nested settings', () => {
  const source = `description = """\n[mcp_servers.tools]\nnot a header\n"""
[mcp_servers.tools]
command = "move"
args = [
  "--flag",
]
[mcp_servers.tools.env]
FOO = "value"
# Don't lose this comment
[mcp_servers.other]
url = "https://example.test/mcp"
`
  const next = removeTomlMcpServer(source, 'tools')
  if (!next) {
    throw new Error('Expected a valid TOML table move')
  }
  expect(next).toContain('description = """\n[mcp_servers.tools]\nnot a header\n"""')
  expect(next).toContain("# Don't lose this comment")
  expect(parseToml(next).mcp_servers).toEqual({ other: { url: 'https://example.test/mcp' } })
})
