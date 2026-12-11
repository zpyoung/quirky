import type { McpServerDetails, McpServerInput } from './mcp-servers'

type SecretRow = { id: number; key: string; value: string; saved: boolean }

let nextRowId = 0
export function newMcpServerSecretRow(key = '', saved = false): SecretRow {
  return { id: ++nextRowId, key, value: '', saved }
}

export type McpServerDraft = {
  name: string
  transport: 'http' | 'command'
  url: string
  command: string
  args: string
  rows: SecretRow[]
}

export const EMPTY_MCP_SERVER_DRAFT: McpServerDraft = {
  name: '',
  transport: 'http',
  url: '',
  command: '',
  args: '',
  rows: []
}

export function mcpServerDraftOf(details: McpServerDetails): McpServerDraft {
  const { server } = details
  const rows = ('url' in server ? server.headers : server.env).map(({ key, configured }) =>
    newMcpServerSecretRow(key, configured)
  )
  return 'url' in server
    ? { ...EMPTY_MCP_SERVER_DRAFT, name: server.name, url: server.url, rows }
    : {
        ...EMPTY_MCP_SERVER_DRAFT,
        name: server.name,
        transport: 'command',
        command: server.command,
        args: server.args.join('\n'),
        rows
      }
}

export function mcpServerInputFromDraft(draft: McpServerDraft): McpServerInput {
  const rows = draft.rows
    .filter((row) => row.key.trim() !== '' || row.value !== '')
    .map((row) =>
      row.saved && row.value === ''
        ? { key: row.key.trim(), keep: true as const }
        : { key: row.key.trim(), value: row.value }
    )
  return draft.transport === 'http'
    ? { name: draft.name.trim(), url: draft.url.trim(), transport: 'http', headers: rows }
    : {
        name: draft.name.trim(),
        command: draft.command.trim(),
        args: draft.args.split('\n').filter((arg) => arg !== ''),
        env: rows
      }
}
