import { useRef, useState } from 'react'
import { Pressable, Switch, Text, View } from 'react-native'
import {
  MCP_SERVER_AGENTS,
  type McpHostList,
  type McpServerDetails,
  type McpServerInput
} from '../../../src/shared/mcp-servers/mcp-servers'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'
import { MobileMcpServerEditor } from './MobileMcpServerEditor'
import { MobileMcpOAuthControls } from './MobileMcpOAuthControls'
import {
  mobileMcpAdd,
  mobileMcpDetails,
  mobileMcpList,
  mobileMcpRemove,
  mobileMcpSetAgentDelivery,
  mobileMcpSetAgentEnabled,
  mobileMcpSetWorkspaces,
  mobileMcpUpdate
} from './mobile-mcp-operations'

const REQUEST = { failWhenDisconnected: true }
type Editor = { details: McpServerDetails | null }

export function MobileMcpServers({
  client
}: {
  client: Parameters<typeof mobileMcpList.request>[0]
}) {
  const t = useMobileTranslation()
  const [list, setList] = useState<McpHostList | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)

  const load = async () => {
    setList(mobileMcpList.interpret(await mobileMcpList.request(client, undefined, REQUEST)))
  }
  const run = async (work: () => Promise<void>) => {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (failure) {
      if (isRpcDeliveryUnknown(failure)) {
        setList(null)
        setEditor(null)
        setConfirmRemove(null)
        setError(
          t(
            'host.mcp.deliveryUnknown',
            'The host did not confirm the change. Reload before trying again.'
          )
        )
      } else {
        setError(
          failure instanceof Error
            ? failure.message
            : t('host.mcp.failed', 'Could not change MCP servers.')
        )
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const save = (config: McpServerInput) => {
    void run(async () => {
      if (editor?.details) {
        const { id, version } = editor.details
        mobileMcpUpdate.interpret(
          await mobileMcpUpdate.request(client, { id, version, config }, REQUEST)
        )
      } else {
        mobileMcpAdd.interpret(
          await mobileMcpAdd.request(
            client,
            {
              config,
              workspaces: { later: false, on: [], off: [] }
            },
            REQUEST
          )
        )
      }
      setEditor(null)
      await load()
    })
  }
  const button = (label: string, onPress: () => void, disabled = busy) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      style={[styles.button, disabled && styles.disabled]}
      onPress={onPress}
    >
      <Text style={styles.buttonLabel}>{label}</Text>
    </Pressable>
  )
  const agents = [
    ...new Set([...(list?.terminalAgents ?? MCP_SERVER_AGENTS), ...(list?.chatAgents ?? [])])
  ]
  const toggle = (label: string, value: boolean, onValueChange: (on: boolean) => void) => (
    <View key={label} style={styles.row}>
      <Text style={styles.secondary}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={busy}
        onValueChange={onValueChange}
      />
    </View>
  )
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('host.mcp.title', 'MCP servers')}
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {!list
        ? button(
            busy
              ? t('host.mcp.loading', 'Loading MCP servers…')
              : t('host.mcp.load', 'Load MCP servers'),
            () => void run(load)
          )
        : null}
      {list && !editor ? (
        <>
          <Text style={styles.secondary}>
            {t(
              'host.mcp.newSessions',
              'Changes apply to new agent sessions. New servers start off by default.'
            )}
          </Text>
          <View style={styles.row}>
            {button(t('host.mcp.add', 'Add server'), () => {
              setConfirmRemove(null)
              setEditor({ details: null })
            })}
            {button(t('host.mcp.refresh', 'Refresh'), () => void run(load))}
          </View>
          {agents.map((agent) =>
            toggle(
              t('host.mcp.enableDelivery', 'Give host servers to {{agent}}', { agent }),
              !list.agentsOff.includes(agent),
              (enabled) =>
                void run(async () => {
                  const params = { agent, enabled }
                  mobileMcpSetAgentDelivery.interpret(
                    await mobileMcpSetAgentDelivery.request(client, params, REQUEST)
                  )
                  await load()
                })
            )
          )}
          {list.servers.map((server) => (
            <View key={server.id} style={styles.item}>
              <Text accessibilityRole="header" style={styles.heading}>
                {server.name}
              </Text>
              <Text style={styles.secondary}>
                {server.transport === 'http'
                  ? t('host.mcp.transport.http', 'HTTP')
                  : t('host.mcp.transport.command', 'Command')}
              </Text>
              {list.canSaveSecrets &&
              typeof server.oauthSignedIn === 'boolean' &&
              !server.secretNames.some((name) => name.toLowerCase() === 'authorization') ? (
                <MobileMcpOAuthControls client={client} server={server} reload={load} />
              ) : null}
              {toggle(
                t('host.mcp.enableByDefault', 'Enable {{name}} by default', { name: server.name }),
                server.workspaces.later,
                (later) =>
                  void run(async () => {
                    const params = {
                      id: server.id,
                      base: server.workspaces,
                      workspaces: { ...server.workspaces, later }
                    }
                    mobileMcpSetWorkspaces.interpret(
                      await mobileMcpSetWorkspaces.request(client, params, REQUEST)
                    )
                    await load()
                  })
              )}
              {agents.map((agent) =>
                toggle(
                  t('host.mcp.enableForAgent', 'Enable {{name}} for {{agent}}', {
                    name: server.name,
                    agent
                  }),
                  !server.agentsOff.includes(agent),
                  (enabled) =>
                    void run(async () => {
                      const params = { id: server.id, agent, enabled }
                      mobileMcpSetAgentEnabled.interpret(
                        await mobileMcpSetAgentEnabled.request(client, params, REQUEST)
                      )
                      await load()
                    })
                )
              )}
              {confirmRemove === server.id ? (
                <>
                  <Text style={styles.error}>
                    {t(
                      'host.mcp.removeWarning',
                      'Remove {{name}} and its saved values from this host?',
                      { name: server.name }
                    )}
                  </Text>
                  <View style={styles.row}>
                    {button(
                      t('host.mcp.removeConfirm', 'Remove server'),
                      () =>
                        void run(async () => {
                          mobileMcpRemove.interpret(
                            await mobileMcpRemove.request(client, { id: server.id }, REQUEST)
                          )
                          setConfirmRemove(null)
                          await load()
                        })
                    )}
                    {button(t('common.cancel', 'Cancel'), () => setConfirmRemove(null))}
                  </View>
                </>
              ) : (
                <View style={styles.row}>
                  {button(
                    t('host.mcp.edit', 'Edit'),
                    () =>
                      void run(async () => {
                        const reply = await mobileMcpDetails.request(
                          client,
                          { id: server.id },
                          REQUEST
                        )
                        setConfirmRemove(null)
                        setEditor({ details: mobileMcpDetails.interpret(reply) })
                      })
                  )}
                  {button(t('host.mcp.remove', 'Remove'), () => setConfirmRemove(server.id))}
                </View>
              )}
            </View>
          ))}
        </>
      ) : null}
      {list && editor ? (
        <MobileMcpServerEditor
          details={editor.details}
          busy={busy}
          canSaveSecrets={list.canSaveSecrets}
          onCancel={() => setEditor(null)}
          onSave={save}
        />
      ) : null}
    </View>
  )
}
