import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import type { McpOAuthAttemptStatus, McpServer } from '../../../src/shared/mcp-servers/mcp-servers'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-link'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'
import {
  mobileMcpOAuthCancel,
  mobileMcpOAuthFinish,
  mobileMcpOAuthSignOut,
  mobileMcpOAuthStart,
  mobileMcpOAuthStatus
} from './mobile-mcp-operations'

const REQUEST = { failWhenDisconnected: true }
type Attempt = { attemptId: string; authorizationUrl: string }

export function MobileMcpOAuthControls({
  client,
  server,
  reload
}: {
  client: Parameters<typeof mobileMcpOAuthStart.request>[0]
  server: McpServer
  reload: () => Promise<void>
}) {
  const t = useMobileTranslation()
  const [editing, setEditing] = useState(false)
  const [issuer, setIssuer] = useState('')
  const [redirect, setRedirect] = useState('')
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const active = useRef<Attempt | null>(null)
  const alive = useRef(false)
  const locked = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const pending = active.current
      if (pending) {
        void mobileMcpOAuthCancel
          .request(client, { attemptId: pending.attemptId }, REQUEST)
          .catch(() => undefined)
      }
    }
  }, [client])

  const run = (work: () => Promise<void>) => {
    if (locked.current) {
      return
    }
    locked.current = true
    setBusy(true)
    setNotice('')
    void work()
      .catch((error: unknown) => {
        if (alive.current) {
          setNotice(
            error instanceof Error
              ? error.message
              : t('host.mcp.oauth.failed', 'Sign-in did not complete.')
          )
        }
      })
      .finally(() => {
        locked.current = false
        if (alive.current) {
          setBusy(false)
        }
      })
  }
  const reset = () => {
    setAttempt(null)
    active.current = null
    setEditing(false)
    setRedirect('')
  }
  const handleStatus = async (status: McpOAuthAttemptStatus) => {
    if (status === 'signed-in') {
      reset()
      await reload()
    } else if (status === 'failed' || status === 'cancelled') {
      reset()
      setNotice(t('host.mcp.oauth.failed', 'Sign-in did not complete.'))
    } else {
      setNotice(t('host.mcp.oauth.waiting', 'Waiting for the browser to finish sign-in.'))
    }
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
  const inputStyle = ownStyles.input
  return (
    <View style={styles.section}>
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.secondary}>
          {notice}
        </Text>
      ) : null}
      {server.oauthSignedIn ? (
        <View style={styles.row}>
          <Text style={styles.secondary}>{t('host.mcp.oauth.signedIn', 'Signed in')}</Text>
          {button(t('host.mcp.oauth.signOut', 'Sign out'), () =>
            run(async () => {
              mobileMcpOAuthSignOut.interpret(
                await mobileMcpOAuthSignOut.request(client, { id: server.id }, REQUEST)
              )
              await reload()
            })
          )}
        </View>
      ) : !editing ? (
        button(t('host.mcp.oauth.signIn', 'Sign in'), () => setEditing(true))
      ) : (
        <>
          {attempt ? (
            <>
              {button(t('host.mcp.oauth.open', 'Open sign-in page'), () => {
                try {
                  const url = new URL(attempt.authorizationUrl)
                  if (
                    (url.protocol !== 'https:' &&
                      !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
                    url.username ||
                    url.password
                  ) {
                    throw new Error('Invalid authorization URL.')
                  }
                  openExternalLink(url.href)
                } catch {
                  setNotice(
                    t('host.mcp.oauth.unsafe', 'The host returned an unsafe sign-in address.')
                  )
                }
              })}
              <Text style={styles.secondary}>
                {t(
                  'host.mcp.oauth.copyAddress',
                  'Copy the full callback address from the browser and paste it here, even if the page did not open.'
                )}
              </Text>
              <TextInput
                accessibilityLabel={t('host.mcp.oauth.callback', 'Callback address')}
                style={inputStyle}
                value={redirect}
                onChangeText={setRedirect}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
              />
              {button(
                t('host.mcp.oauth.finish', 'Finish sign-in'),
                () =>
                  run(async () => {
                    const { status } = mobileMcpOAuthFinish.interpret(
                      await mobileMcpOAuthFinish.request(
                        client,
                        { attemptId: attempt.attemptId, redirect: redirect.trim() },
                        REQUEST
                      )
                    )
                    setRedirect('')
                    await handleStatus(status)
                  }),
                busy || !redirect.trim()
              )}
              {button(t('host.mcp.oauth.status', 'Check status'), () =>
                run(async () => {
                  const { status } = mobileMcpOAuthStatus.interpret(
                    await mobileMcpOAuthStatus.request(
                      client,
                      { attemptId: attempt.attemptId },
                      REQUEST
                    )
                  )
                  await handleStatus(status)
                })
              )}
            </>
          ) : (
            <>
              <Text style={styles.secondary}>
                {t('host.mcp.oauth.issuer', 'Authorization server (optional)')}
              </Text>
              <TextInput
                accessibilityLabel={t('host.mcp.oauth.issuer', 'Authorization server (optional)')}
                style={inputStyle}
                value={issuer}
                onChangeText={setIssuer}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
              />
              {button(t('host.mcp.oauth.prepare', 'Prepare sign-in'), () =>
                run(async () => {
                  const opened = mobileMcpOAuthStart.interpret(
                    await mobileMcpOAuthStart.request(
                      client,
                      { id: server.id, issuer: issuer.trim() || undefined },
                      REQUEST
                    )
                  )
                  if (!alive.current) {
                    await mobileMcpOAuthCancel.request(
                      client,
                      { attemptId: opened.attemptId },
                      REQUEST
                    )
                    return
                  }
                  active.current = opened
                  setAttempt(opened)
                })
              )}
            </>
          )}
          {button(t('common.cancel', 'Cancel'), () =>
            run(async () => {
              if (attempt) {
                await mobileMcpOAuthCancel.request(
                  client,
                  { attemptId: attempt.attemptId },
                  REQUEST
                )
              }
              reset()
            })
          )}
        </>
      )}
    </View>
  )
}

const ownStyles = themedStyleSheet(() => ({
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
