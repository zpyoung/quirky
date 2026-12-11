import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import {
  EMPTY_MCP_SERVER_DRAFT,
  mcpServerDraftOf,
  mcpServerInputFromDraft,
  newMcpServerSecretRow,
  type McpServerDraft
} from '../../../src/shared/mcp-servers/mcp-server-editor-draft'
import {
  mcpServerInputError,
  type McpServerDetails,
  type McpServerInput
} from '../../../src/shared/mcp-servers/mcp-servers'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { computerMaintenanceStyles as controls } from './computer-maintenance-styles'

export function MobileMcpServerEditor({
  details,
  canSaveSecrets,
  busy,
  onSave,
  onCancel
}: {
  details: McpServerDetails | null
  canSaveSecrets: boolean
  busy: boolean
  onSave: (input: McpServerInput) => void
  onCancel: () => void
}) {
  const t = useMobileTranslation()
  const [draft, setDraft] = useState(() =>
    details ? mcpServerDraftOf(details) : EMPTY_MCP_SERVER_DRAFT
  )
  const [validation, setValidation] = useState<string | null>(null)
  const http = draft.transport === 'http'
  const change = (patch: Partial<McpServerDraft>) => {
    setValidation(null)
    setDraft((current) => ({ ...current, ...patch }))
  }
  const changeRow = (id: number, patch: Partial<McpServerDraft['rows'][number]>) => {
    change({ rows: draft.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)) })
  }
  const save = () => {
    const input = mcpServerInputFromDraft(draft)
    const problem = mcpServerInputError(input)
    if (problem) {
      setValidation(problem)
      return
    }
    onSave(input)
  }
  const nameLabel = t('host.mcp.editor.name', 'Server name')
  const targetLabel = http
    ? t('host.mcp.editor.url', 'Server URL')
    : t('host.mcp.editor.command', 'Executable')
  const argsLabel = t('host.mcp.editor.args', 'Arguments (one per line)')
  const nameOfSecret = http
    ? t('host.mcp.editor.header', 'Header name')
    : t('host.mcp.editor.env', 'Environment variable')
  const valueLabel = t('host.mcp.editor.value', 'Value')
  return (
    <View style={controls.item}>
      <Text accessibilityRole="header" style={controls.heading}>
        {details
          ? t('host.mcp.editor.edit', 'Edit MCP server')
          : t('host.mcp.editor.add', 'Add MCP server')}
      </Text>
      {!details ? (
        <MobileSegmentedControl
          selected={draft.transport}
          onSelect={(transport) => change({ transport, rows: [] })}
          segments={
            [
              { value: 'http', label: t('host.mcp.transport.http', 'HTTP') },
              { value: 'command', label: t('host.mcp.transport.command', 'Command') }
            ] as const
          }
          disabled={busy}
        />
      ) : null}
      <TextInput
        accessibilityLabel={nameLabel}
        placeholder={nameLabel}
        value={draft.name}
        onChangeText={(name) => change({ name })}
        editable={!busy}
        autoCapitalize="none"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
      />
      <TextInput
        accessibilityLabel={targetLabel}
        placeholder={targetLabel}
        value={http ? draft.url : draft.command}
        onChangeText={(value) => change(http ? { url: value } : { command: value })}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={colors.textMuted}
        style={styles.input}
      />
      {http ? null : (
        <TextInput
          accessibilityLabel={argsLabel}
          placeholder={argsLabel}
          value={draft.args}
          onChangeText={(args) => change({ args })}
          editable={!busy}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          placeholderTextColor={colors.textMuted}
          style={styles.input}
        />
      )}
      {draft.rows.map((row) => (
        <View key={row.id} style={controls.item}>
          <TextInput
            accessibilityLabel={nameOfSecret}
            placeholder={nameOfSecret}
            value={row.key}
            onChangeText={(key) => changeRow(row.id, { key })}
            editable={!busy && !row.saved}
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={colors.textMuted}
            style={styles.input}
          />
          <TextInput
            accessibilityLabel={valueLabel}
            placeholder={
              row.saved
                ? t('host.mcp.editor.keepValue', 'Saved value (leave blank to keep)')
                : valueLabel
            }
            secureTextEntry
            value={row.value}
            onChangeText={(value) => changeRow(row.id, { value })}
            editable={!busy && canSaveSecrets}
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={colors.textMuted}
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={controls.button}
            onPress={() => change({ rows: draft.rows.filter(({ id }) => id !== row.id) })}
          >
            <Text style={controls.buttonLabel}>
              {t('host.mcp.editor.removeValue', 'Remove value')}
            </Text>
          </Pressable>
        </View>
      ))}
      {canSaveSecrets ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={controls.button}
          onPress={() => change({ rows: [...draft.rows, newMcpServerSecretRow()] })}
        >
          <Text style={controls.buttonLabel}>
            {http
              ? t('host.mcp.editor.addHeader', 'Add header')
              : t('host.mcp.editor.addEnv', 'Add environment variable')}
          </Text>
        </Pressable>
      ) : (
        <Text style={controls.secondary}>
          {t('host.mcp.editor.noKeychain', 'This host cannot save new secret values.')}
        </Text>
      )}
      {validation ? (
        <Text accessibilityRole="alert" style={controls.error}>
          {validation}
        </Text>
      ) : null}
      <View style={controls.row}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={[controls.button, busy && controls.disabled]}
          onPress={save}
        >
          <Text style={controls.buttonLabel}>{t('host.mcp.editor.save', 'Save server')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={controls.button}
          onPress={onCancel}
        >
          <Text style={controls.buttonLabel}>{t('common.cancel', 'Cancel')}</Text>
        </Pressable>
      </View>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  input: {
    minHeight: 40,
    color: colors.textPrimary,
    backgroundColor: colors.bgBase,
    borderRadius: radii.button,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    fontSize: typography.bodySize
  }
}))
