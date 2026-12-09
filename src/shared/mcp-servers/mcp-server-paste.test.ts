import { describe, expect, it } from 'vitest'
import { parseMcpServersPaste as paste } from './mcp-server-paste'
import { mergeMcpServerWorkspaces } from './mcp-servers'

describe('parseMcpServersPaste', () => {
  it('reads a URL, a start command with leading env, and an mcpServers block', () => {
    expect(paste('https://mcp.notion.com/mcp')).toEqual([
      { name: 'notion', url: 'https://mcp.notion.com/mcp' }
    ])
    expect(paste('API_KEY=abc npx -y @sentry/mcp-server')).toEqual([
      {
        name: 'sentry',
        command: 'npx',
        args: ['-y', '@sentry/mcp-server'],
        env: { API_KEY: 'abc' }
      }
    ])
    expect(
      paste('{"mcpServers":{"gh":{"url":"https://x.dev/mcp","headers":{"Authorization":"t"}}}}')
    ).toEqual([{ name: 'gh', url: 'https://x.dev/mcp', headers: { Authorization: 't' } }])
  })

  it('refuses entries it would change: substituted values and tool filters', () => {
    expect(() => paste('{"mcpServers":{"a":{"url":"https://x.dev/${TOKEN}"}}}')).toThrow(
      /no server it can add/
    )
    expect(() => paste('{"mcpServers":{"a":{"command":"x","includeTools":["read"]}}}')).toThrow(
      /no server it can add/
    )
  })

  it('handles --, OAuth flags, unknown flags, and empty inline values in mcp add commands', () => {
    expect(
      paste('claude mcp add-json -s user -- weather \'{"type":"stdio","command":"/bin/weather"}\'')
    ).toEqual([{ name: 'weather', command: '/bin/weather', args: [] }])
    expect(() =>
      paste('claude mcp add-json --unknown \'{"type":"stdio","command":"/bin/weather"}\'')
    ).toThrow(/mcp add command/)
    expect(() =>
      paste('claude mcp add-json --client-id abc srv \'{"type":"http","url":"https://x.dev/mcp"}\'')
    ).toThrow(/OAuth/)
    expect(() => paste('claude mcp add --transport= sentry https://x.dev/mcp')).toThrow(
      /mcp add command/
    )
    expect(() => paste('codex mcp add gh --url=')).toThrow(/mcp add command/)
    expect(() => paste('claude mcp add gh -e TOKEN=$TOKEN -- npx gh-mcp')).toThrow(/VARIABLES/)
  })
})

describe('mergeMcpServerWorkspaces', () => {
  it('keeps another client’s save for workspaces this edit didn’t touch', () => {
    const base = { later: true, on: [], off: [] }
    const stored = { later: true, on: [], off: ['repo-b'] }
    const next = { later: true, on: [], off: ['repo-a'] }
    expect(mergeMcpServerWorkspaces(stored, base, next)).toEqual({
      later: true,
      on: [],
      off: ['repo-b', 'repo-a']
    })
  })
})

describe('MCP target redaction', () => {
  it('redacts key-like query values and token-shaped values, leaving the rest', async () => {
    const { redactMcpArgs, redactMcpUrl, MCP_REDACTED_VALUE } =
      await import('./mcp-server-redaction')
    expect(redactMcpUrl('https://h.dev/mcp?key=abc&region=us')).toBe(
      `https://h.dev/mcp?key=${MCP_REDACTED_VALUE}&region=us`
    )
    expect(redactMcpUrl('https://mcp.notion.com/mcp')).toBe('https://mcp.notion.com/mcp')
    expect(redactMcpArgs(['-y', 'pkg', '--token', 'abc', '--api-key=def', '--verbose'])).toEqual([
      '-y',
      'pkg',
      '--token',
      MCP_REDACTED_VALUE,
      `--api-key=${MCP_REDACTED_VALUE}`,
      '--verbose'
    ])
  })
})
