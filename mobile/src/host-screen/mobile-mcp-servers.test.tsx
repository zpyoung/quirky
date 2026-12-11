import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { Pressable, Switch, Text, TextInput } from 'react-native'
import { afterEach, expect, it, vi } from 'vitest'
import type { McpServer } from '../../../src/shared/mcp-servers/mcp-servers'
import { mobileMcpList } from './mobile-mcp-operations'
import { MobileMcpServers } from './MobileMcpServers'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  TextInput: 'TextInput',
  Pressable: 'Pressable',
  Switch: 'Switch',
  StyleSheet: { create: (value: unknown) => value }
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, text: string, args?: Record<string, string>) =>
    text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => args?.[name] ?? '')
}))

let renderer: ReactTestRenderer | undefined

afterEach(async () => {
  await act(async () => renderer?.unmount())
})

it('keeps masked values when editing and requires confirmation before removal', async () => {
  let server: McpServer | null = {
    id: 'test-server',
    name: 'Plans',
    transport: 'http',
    detail: '',
    secretNames: ['authorization'],
    targetSealed: false,
    agentsOff: [],
    workspaces: { later: false, on: ['folder:owned'], off: [] }
  }
  const request = vi.fn<Parameters<typeof mobileMcpList.request>[0]['sendRequest']>(
    async (method, params) => {
      const ok = (result: unknown) => ({
        id: 'reply',
        ok: true as const,
        result,
        _meta: { runtimeId: 'host' }
      })
      if (method === 'mcpServers.list') {
        return ok({ servers: server ? [server] : [], canSaveSecrets: true, agentsOff: [] })
      }
      if (method === 'mcpServers.details') {
        return ok({
          id: 'test-server',
          version: 'saved-version',
          server: {
            name: 'Plans',
            transport: 'http',
            url: 'https://example.test/mcp',
            headers: [{ key: 'authorization', configured: true }]
          }
        })
      }
      if (method === 'mcpServers.update' && server) {
        expect(params).toEqual({
          id: 'test-server',
          version: 'saved-version',
          config: {
            name: 'Travel',
            transport: 'http',
            url: 'https://example.test/mcp',
            headers: [{ key: 'authorization', keep: true }]
          }
        })
        server = { ...server, name: 'Travel' }
        return ok({ server })
      }
      if (method === 'mcpServers.setWorkspaces' && server) {
        expect(params).toEqual({
          id: 'test-server',
          base: server.workspaces,
          workspaces: { later: true, on: ['folder:owned'], off: [] }
        })
        server = { ...server, workspaces: { ...server.workspaces, later: true } }
        return ok({ server })
      }
      if (method === 'mcpServers.remove') {
        server = null
        return ok({ removed: 'test-server' })
      }
      throw new Error(`Unexpected method ${method}`)
    }
  )
  await act(async () => {
    renderer = create(<MobileMcpServers client={{ sendRequest: request }} />)
  })
  async function press(label: string) {
    const button = renderer?.root
      .findAllByType(Pressable)
      .find((item) => item.findAllByType(Text).some((text) => text.props.children === label))
    if (!button) {
      throw new Error(`No button ${label}`)
    }
    await act(async () => button.props.onPress())
  }
  await press('Load MCP servers')
  const defaultSwitch = () =>
    renderer?.root
      .findAllByType(Switch)
      .find((item) => item.props.accessibilityLabel.startsWith('Enable Plans by default'))
  await act(async () => defaultSwitch()?.props.onValueChange(true))
  expect(defaultSwitch()?.props.value).toBe(true)
  await press('Edit')
  const name = renderer?.root
    .findAllByType(TextInput)
    .find((item) => item.props.accessibilityLabel === 'Server name')
  await act(async () => name?.props.onChangeText('Travel'))
  await press('Save server')
  expect(JSON.stringify(renderer?.toJSON())).toContain('Travel')
  await press('Remove')
  expect(JSON.stringify(renderer?.toJSON())).toContain(
    'Remove Travel and its saved values from this host?'
  )
  expect(server?.name).toBe('Travel')
  await press('Remove server')
  expect(JSON.stringify(renderer?.toJSON())).not.toContain('Travel')
})
