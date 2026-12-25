import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { McpServerConfig } from '../../shared/mcp-servers/mcp-server-config'
import {
  mcpServerDraftOf,
  mcpServerInputFromDraft,
  type McpServerDraft
} from '../../shared/mcp-servers/mcp-server-editor-draft'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secret-store'
import {
  addMcpServers,
  mcpServerDetails,
  openMcpServerForLaunch,
  updateMcpServer
} from './mcp-host-list'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'quirky-mcp-host-list-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from([...text].toReversed().join('')),
    decryptString: (bytes) => [...bytes.toString()].toReversed().join(''),
    describeProtectionGap: () => null
  })
})

afterEach(async () => {
  _resetSecretStoreForTests()
  await rm(folder, { recursive: true, force: true })
})

/** Adds `config`, then saves it from the editor's draft with `edit` applied. */
async function addThenEdit(
  config: McpServerConfig,
  edit: (draft: McpServerDraft) => Partial<McpServerDraft>
) {
  const [server] = await addMcpServers([config], { nameGiven: true }, folder)
  if (!server) {
    throw new Error('Could not seed the MCP server')
  }
  const details = await mcpServerDetails(server.id, folder)
  const draft = mcpServerDraftOf(details)
  const input = mcpServerInputFromDraft({ ...draft, ...edit(draft) })
  const stored = () => readFile(join(folder, 'servers.json'), 'utf8')
  return {
    stored,
    before: await stored(),
    save: () => updateMcpServer(server.id, details.version, input, folder),
    launched: () => openMcpServerForLaunch(server.id, 'claude', null, folder)
  }
}

describe('saving a server whose key the editor shows as asterisks', () => {
  it('keeps each key when an argument is added around it', async () => {
    const { save, launched, stored } = await addThenEdit(
      {
        name: 'srv',
        command: 'npx',
        args: ['srv', '--token', 'first-saved-value', '--api-key=second']
      },
      ({ args }) => ({ args: `-y\n${args}\n--verbose` })
    )
    await save()
    expect(await launched()).toMatchObject({
      kind: 'on',
      config: {
        args: ['-y', 'srv', '--token', 'first-saved-value', '--api-key=second', '--verbose']
      }
    })
    expect(await stored()).not.toContain('first-saved-value')
  })

  it('keeps the keys in the path and query when another parameter changes', async () => {
    const { save, launched } = await addThenEdit(
      { name: 'srv', url: 'https://h.example/sk-abcdefghijklmnop/mcp?key=a%2Bb&region=us' },
      ({ url }) => ({ url: url.replace('region=us', 'region=eu') })
    )
    await save()
    expect(await launched()).toMatchObject({
      kind: 'on',
      config: { url: 'https://h.example/sk-abcdefghijklmnop/mcp?key=a%2Bb&region=eu' }
    })
  })

  it.each<[string, McpServerConfig, (draft: McpServerDraft) => Partial<McpServerDraft>]>([
    [
      'the URL moves to another origin',
      { name: 'srv', url: 'https://h.example/mcp?key=abc' },
      ({ url }) => ({ url: url.replace('h.example', 'other.example') })
    ],
    [
      'the path around a redacted token changes',
      { name: 'srv', url: 'https://h.example/sk-abcdefghijklmnop/mcp' },
      ({ url }) => ({ url: url.replace('/mcp', '/sse') })
    ],
    [
      'the flag before the asterisks is renamed',
      { name: 'srv', command: 'npx', args: ['srv', '--token', 'abc'] },
      ({ args }) => ({ args: args.replace('--token', '--password') })
    ],
    [
      'the asterisks could stand for either of two keys',
      { name: 'srv', command: 'npx', args: ['--token', 'abc', '--token', 'def'] },
      ({ args }) => ({ args: args.split('\n').slice(2).join('\n') })
    ]
  ])('refuses and leaves the saved server alone when %s', async (_name, config, edit) => {
    const { save, stored, before } = await addThenEdit(config, edit)
    await expect(save()).rejects.toMatchObject({ code: 'mcp_server_invalid' })
    expect(await stored()).toBe(before)
  })
})
