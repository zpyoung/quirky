import { useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { BottomDrawer } from '../components/BottomDrawer'
import { TaskProviderLogo } from '../components/TaskProviderLogo'
import { openExternalLink } from '../platform/external-link'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import { jiraAccountConnect } from './mobile-jira-operations'
import { styles } from './mobile-tasks-legacy-styles'

export function MobileTasksJiraConnectDrawer({
  client,
  refreshConnection,
  onClose
}: {
  client: RpcClient
  refreshConnection: () => Promise<void>
  onClose: () => void
}) {
  useMobileColorScheme()
  const [siteUrl, setSiteUrl] = useState('')
  const [email, setEmail] = useState('')
  const [apiToken, setApiToken] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState('')
  const ready = saved || Boolean(siteUrl.trim() && email.trim() && apiToken.trim())

  async function connect(): Promise<void> {
    if (!ready || inFlight.current) {
      return
    }
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      if (!saved) {
        const result = jiraAccountConnect.interpret(
          await jiraAccountConnect.request(client, {
            siteUrl: siteUrl.trim(),
            email: email.trim(),
            apiToken: apiToken.trim(),
            authType: 'cloud'
          })
        )
        if (!result.ok) {
          throw new Error(result.error)
        }
        setSaved(true)
        setApiToken('')
      }
      await refreshConnection()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not connect to Jira.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <BottomDrawer
      visible
      contentScrollable
      onClose={() => {
        if (!inFlight.current) {
          onClose()
        }
      }}
    >
      <View style={styles.sheetHeader}>
        <View style={styles.sheetTitleRow}>
          <TaskProviderLogo provider="jira" size={16} color={colors.textPrimary} />
          <Text style={styles.sheetTitle}>Connect Jira Cloud</Text>
        </View>
        <Text style={styles.sheetSubtitle}>
          {saved
            ? 'Credentials saved. Check the connection to continue.'
            : 'Connect this Jira site to the paired host.'}
        </Text>
      </View>
      <View style={styles.createForm}>
        {!saved ? (
          <>
            <Text style={styles.fieldLabel}>Site URL</Text>
            <TextInput
              accessibilityLabel="Site URL"
              style={styles.input}
              placeholder="https://your-team.atlassian.net"
              placeholderTextColor={colors.textMuted}
              value={siteUrl}
              onChangeText={setSiteUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              editable={!busy}
            />
            <Text style={styles.fieldLabel}>Email</Text>
            <TextInput
              accessibilityLabel="Email"
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              editable={!busy}
            />
            <Text style={styles.fieldLabel}>API token</Text>
            <TextInput
              accessibilityLabel="API token"
              style={styles.input}
              value={apiToken}
              onChangeText={setApiToken}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              editable={!busy}
              onSubmitEditing={() => void connect()}
            />
            <Pressable
              accessibilityRole="link"
              style={styles.inlineTextLink}
              onPress={() =>
                openExternalLink('https://id.atlassian.com/manage-profile/security/api-tokens')
              }
            >
              <Text style={styles.inlineTextLinkText}>Manage Atlassian API tokens</Text>
            </Pressable>
          </>
        ) : null}
        {error ? <Text style={styles.detailError}>{error}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={saved ? 'Check connection' : 'Connect Jira'}
          disabled={!ready || busy}
          style={[styles.createButton, (!ready || busy) && styles.createButtonDisabled]}
          onPress={() => void connect()}
        >
          {busy ? (
            <ActivityIndicator size="small" color={colors.bgBase} />
          ) : (
            <Text style={styles.createButtonText}>{saved ? 'Check connection' : 'Connect'}</Text>
          )}
        </Pressable>
      </View>
    </BottomDrawer>
  )
}
