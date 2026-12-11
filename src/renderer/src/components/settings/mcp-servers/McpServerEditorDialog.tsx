import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import {
  mcpServerInputError,
  type McpServerDetails,
  type McpServerInput
} from '../../../../../shared/mcp-servers/mcp-servers'
import { MCP_REDACTED_VALUE } from '../../../../../shared/mcp-servers/mcp-server-redaction'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { translate } from '@/i18n/i18n'
import {
  addMcpServer,
  addMcpServersFromPaste,
  previewMcpPaste,
  updateMcpServer,
  type McpPastePreview
} from '@/runtime/mcp-servers-client'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs'
import { Textarea } from '../../ui/textarea'

type SecretRow = { id: number; key: string; value: string; saved: boolean }

let nextRowId = 0
const rowId = (): number => ++nextRowId

type Draft = {
  name: string
  transport: 'http' | 'command'
  url: string
  command: string
  args: string
  rows: SecretRow[]
}

const EMPTY_DRAFT: Draft = {
  name: '',
  transport: 'http',
  url: '',
  command: '',
  args: '',
  rows: []
}

function draftOf(details: McpServerDetails): Draft {
  const { server } = details
  const rows = ('url' in server ? server.headers : server.env).map((row) => ({
    id: rowId(),
    key: row.key,
    value: '',
    saved: row.configured
  }))
  return 'url' in server
    ? { ...EMPTY_DRAFT, name: server.name, transport: 'http', url: server.url, rows }
    : {
        ...EMPTY_DRAFT,
        name: server.name,
        transport: 'command',
        command: server.command,
        args: server.args.join('\n'),
        rows
      }
}

function inputOf(draft: Draft): McpServerInput {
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function DetailsForm({
  draft,
  onChange,
  canSaveSecrets
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  canSaveSecrets: boolean
}): React.JSX.Element {
  const http = draft.transport === 'http'
  const sealedShown = (http ? draft.url : draft.args).includes(MCP_REDACTED_VALUE)
  const setRow = (index: number, row: Partial<SecretRow>) =>
    onChange({
      ...draft,
      rows: draft.rows.map((current, i) => (i === index ? { ...current, ...row } : current))
    })
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="mcp-server-name">
          {translate('components.settings.mcpServers.name', 'Name')}
        </Label>
        <Input
          id="mcp-server-name"
          value={draft.name}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder={translate(
            'auto.components.settings.mcp.servers.McpServerEditorDialog.8184bac265',
            'github'
          )}
        />
      </div>
      <Tabs
        value={draft.transport}
        onValueChange={(value) =>
          onChange({ ...draft, transport: value === 'command' ? 'command' : 'http', rows: [] })
        }
      >
        <TabsList>
          <TabsTrigger value="http">
            {translate('components.settings.mcpServers.transportHttp', 'URL')}
          </TabsTrigger>
          <TabsTrigger value="command">
            {translate('components.settings.mcpServers.transportCommand', 'Command')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {http ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="mcp-server-url">
            {translate('components.settings.mcpServers.url', 'Server URL')}
          </Label>
          <Input
            id="mcp-server-url"
            value={draft.url}
            onChange={(event) => onChange({ ...draft, url: event.target.value })}
            placeholder={translate(
              'auto.components.settings.mcp.servers.McpServerEditorDialog.c4f2008bcb',
              'https://mcp.example.com/mcp'
            )}
          />
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mcp-server-command">
              {translate('components.settings.mcpServers.command', 'Executable')}
            </Label>
            <Input
              id="mcp-server-command"
              value={draft.command}
              onChange={(event) => onChange({ ...draft, command: event.target.value })}
              placeholder={translate(
                'auto.components.settings.mcp.servers.McpServerEditorDialog.45d4371248',
                'npx'
              )}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mcp-server-args">
              {translate('components.settings.mcpServers.args', 'Arguments, one per line')}
            </Label>
            <Textarea
              id="mcp-server-args"
              rows={3}
              value={draft.args}
              onChange={(event) => onChange({ ...draft, args: event.target.value })}
              placeholder={translate(
                'auto.components.settings.mcp.servers.McpServerEditorDialog.f8c05af90a',
                '-y\n@modelcontextprotocol/server-filesystem'
              )}
            />
          </div>
        </>
      )}
      {sealedShown ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.settings.mcpServers.sealedTargetHint',
            'Keys and tokens here are encrypted on the host and shown as asterisks. Leave them as shown to keep them.'
          )}
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <Label>
            {http
              ? translate('components.settings.mcpServers.headers', 'Headers')
              : translate('components.settings.mcpServers.env', 'Environment')}
          </Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canSaveSecrets}
            onClick={() =>
              onChange({
                ...draft,
                rows: [...draft.rows, { id: rowId(), key: '', value: '', saved: false }]
              })
            }
          >
            <Plus />
            {translate('components.settings.mcpServers.addRow', 'Add')}
          </Button>
        </div>
        {canSaveSecrets ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.settings.mcpServers.secretsNote',
              'Values are encrypted at rest on this host and never written to an agent’s config file. Agents Quirky starts here can still read them.'
            )}
          </p>
        ) : (
          <p className="text-xs text-status-warning">
            {translate(
              'components.settings.mcpServers.secretsUnavailable',
              'This host can’t seal saved values, so it can’t keep headers or environment values.'
            )}
          </p>
        )}
        {draft.rows.map((row, index) => (
          <div key={row.id} className="flex items-center gap-2">
            <Input
              className="flex-1"
              value={row.key}
              aria-label={translate('components.settings.mcpServers.rowName', 'Name')}
              placeholder={
                http
                  ? translate(
                      'auto.components.settings.mcp.servers.McpServerEditorDialog.98cd770103',
                      'Authorization'
                    )
                  : translate(
                      'auto.components.settings.mcp.servers.McpServerEditorDialog.ae7decaa37',
                      'API_KEY'
                    )
              }
              onChange={(event) => setRow(index, { key: event.target.value })}
            />
            <Input
              className="flex-1"
              type="password"
              value={row.value}
              aria-label={translate('components.settings.mcpServers.rowValue', 'Value')}
              placeholder={
                row.saved
                  ? translate('components.settings.mcpServers.savedValue', 'Saved value')
                  : ''
              }
              onChange={(event) => setRow(index, { value: event.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={translate('components.settings.mcpServers.removeRow', 'Remove row')}
              onClick={() => onChange({ ...draft, rows: draft.rows.filter((_, i) => i !== index) })}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
    </div>
  )
}

export type McpServerEditorTarget = { kind: 'add' } | { kind: 'edit'; details: McpServerDetails }

export function McpServerEditorDialog({
  target,
  host,
  canSaveSecrets,
  onClose
}: {
  target: McpServerEditorTarget | null
  host: RuntimeClientTarget
  canSaveSecrets: boolean
  onClose: () => void
}): React.JSX.Element {
  const editing = target?.kind === 'edit' ? target.details : null
  const [mode, setMode] = useState<'paste' | 'details'>('paste')
  const [paste, setPaste] = useState('')
  const [preview, setPreview] = useState<McpPastePreview[] | null>(null)
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setMode(editing ? 'details' : 'paste')
    setPaste('')
    setPreview(null)
    setDraft(editing ? draftOf(editing) : EMPTY_DRAFT)
    setError(null)
    setBusy(false)
  }, [target, editing])

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  const checkPaste = () =>
    run(async () => {
      setPreview(await previewMcpPaste(host, paste))
    })

  const save = () =>
    run(async () => {
      if (mode === 'paste' && !editing) {
        await addMcpServersFromPaste(host, paste)
        onClose()
        return
      }
      const input = inputOf(draft)
      const problem = mcpServerInputError(input)
      if (problem) {
        setError(problem)
        return
      }
      await (editing
        ? updateMcpServer(host, editing.id, editing.version, input)
        : addMcpServer(host, input))
      onClose()
    })

  const pasteReady = mode === 'paste' && preview !== null && preview.length > 0

  return (
    <Dialog open={target !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing
              ? translate('components.settings.mcpServers.editTitle', 'Edit {{name}}', {
                  name: editing.server.name
                })
              : translate('components.settings.mcpServers.addTitle', 'Add an MCP server')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.settings.mcpServers.dialogDescription',
              'Claude Code and Codex terminals on this host get it when they start.'
            )}
          </DialogDescription>
        </DialogHeader>
        {editing ? (
          <DetailsForm draft={draft} onChange={setDraft} canSaveSecrets={canSaveSecrets} />
        ) : (
          <Tabs
            value={mode}
            onValueChange={(value) => {
              setMode(value === 'details' ? 'details' : 'paste')
              setError(null)
            }}
          >
            <TabsList>
              <TabsTrigger value="paste">
                {translate('components.settings.mcpServers.pasteTab', 'Paste')}
              </TabsTrigger>
              <TabsTrigger value="details">
                {translate('components.settings.mcpServers.detailsTab', 'Enter details')}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="paste" className="flex flex-col gap-2 pt-2">
              <Textarea
                rows={6}
                value={paste}
                aria-label={translate('components.settings.mcpServers.pasteLabel', 'Server to add')}
                placeholder={translate(
                  'components.settings.mcpServers.pastePlaceholder',
                  'A URL, a start command, an mcpServers JSON block, or claude/codex mcp add lines'
                )}
                onChange={(event) => {
                  setPaste(event.target.value)
                  setPreview(null)
                }}
              />
              {preview ? (
                <ul className="flex flex-col gap-1 text-sm">
                  {preview.map((server) => (
                    <li key={server.name} className="min-w-0">
                      <span className="font-medium">{server.name}</span>
                      <span className="ml-2 truncate text-xs text-muted-foreground">
                        {server.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </TabsContent>
            <TabsContent value="details" className="pt-2">
              <DetailsForm draft={draft} onChange={setDraft} canSaveSecrets={canSaveSecrets} />
            </TabsContent>
          </Tabs>
        )}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {translate('components.settings.mcpServers.cancel', 'Cancel')}
          </Button>
          {mode === 'paste' && !editing && !pasteReady ? (
            <Button type="button" disabled={busy || paste.trim() === ''} onClick={checkPaste}>
              {translate('components.settings.mcpServers.check', 'Check')}
            </Button>
          ) : (
            <Button type="button" disabled={busy} onClick={save}>
              {editing
                ? translate('components.settings.mcpServers.save', 'Save')
                : pasteReady && preview.length > 1
                  ? translate('components.settings.mcpServers.addMany', 'Add {{count}} servers', {
                      count: preview.length
                    })
                  : translate('components.settings.mcpServers.add', 'Add server')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
