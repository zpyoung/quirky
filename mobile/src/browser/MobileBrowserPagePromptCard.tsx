import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import {
  BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN,
  type BrowserSitePermission
} from '../../../src/shared/browser-site-permission'
import { colors } from '../theme/mobile-theme'
import { mobileBrowserPaneStyles as styles } from './mobile-browser-pane-styles'
import type { MobileBrowserPagePrompt } from './use-mobile-browser-page-prompts'

const PERMISSION_LABEL: Record<BrowserSitePermission, string> = {
  camera: 'Use the camera',
  microphone: 'Use the microphone',
  location: 'Get the computer’s location',
  notifications: 'Show notifications',
  clipboard: 'See text and images copied to the clipboard',
  midi: 'Use connected MIDI devices',
  'window-management': 'Manage windows on all connected displays',
  'idle-detection': 'Know when someone is actively using the computer',
  'local-network': 'Access apps on the computer and devices on its local network'
}

export function MobileBrowserPagePromptCard({
  prompt,
  answer
}: {
  prompt: MobileBrowserPagePrompt
  answer: (choice: unknown) => Promise<void>
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const { request, pending, error } = prompt
  const site =
    request.details.origin === BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN
      ? 'Local files on the host computer'
      : (request.details.origin ?? 'A page in the browser')
  const permission = request.kind === 'site-permission'
  const auth = request.kind === 'http-auth'
  const accept = () => void answer(permission ? 'allow' : auth ? { username, password } : true)

  return (
    <View style={styles.dialogOverlay} accessibilityViewIsModal>
      <View style={styles.dialogCard}>
        <Text style={styles.dialogTitle}>
          {permission
            ? 'Browser permission'
            : auth
              ? 'Sign in'
              : `Open this ${request.details.scheme} link?`}
        </Text>
        {request.kind === 'site-permission' ? (
          <>
            <Text style={styles.dialogMessage}>{site} wants to:</Text>
            {request.details.permissions.map((item) => (
              <Text key={item} style={styles.dialogMessage}>
                {PERMISSION_LABEL[item]}
              </Text>
            ))}
          </>
        ) : request.kind === 'http-auth' ? (
          <>
            <Text style={styles.dialogMessage}>{site} is asking for a username and password.</Text>
            {request.details.origin.startsWith('http:') ? (
              <Text style={styles.dialogMessage}>
                The host’s connection to this site is not encrypted.
              </Text>
            ) : null}
            {request.details.retry ? (
              <Text style={styles.dialogError}>That username or password didn’t work.</Text>
            ) : null}
            <TextInput
              style={styles.promptInput}
              value={username}
              onChangeText={setUsername}
              placeholder="Username"
              accessibilityLabel="Username"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!pending}
            />
            <TextInput
              style={styles.promptInput}
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              accessibilityLabel="Password"
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              editable={!pending}
              onSubmitEditing={accept}
            />
          </>
        ) : (
          <Text style={styles.dialogMessage}>{site} wants to open another app on this device.</Text>
        )}
        {error ? <Text style={styles.dialogError}>{error}</Text> : null}
        <View style={styles.dialogActions}>
          <Pressable
            accessibilityRole="button"
            disabled={pending}
            style={[styles.dialogButton, pending && styles.dialogButtonDisabled]}
            onPress={() => void answer(permission ? 'block' : null)}
          >
            <Text style={styles.dialogButtonText}>{permission ? 'Block' : 'Cancel'}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={pending}
            style={[
              styles.dialogButton,
              styles.dialogButtonPrimary,
              pending && styles.dialogButtonDisabled
            ]}
            onPress={accept}
          >
            <Text style={[styles.dialogButtonText, styles.dialogButtonPrimaryText]}>
              {permission ? 'Allow' : auth ? 'Sign in' : 'Open link'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  )
}
