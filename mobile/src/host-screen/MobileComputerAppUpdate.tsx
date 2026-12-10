import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ConfirmModal } from '../components/ConfirmModal'
import type { RpcClient } from '../transport/rpc-client'
import {
  desktopAppUpdateCheck,
  desktopAppUpdateDownload,
  desktopAppUpdateInstall,
  desktopAppUpdateStatus,
  type MobileAppUpdateSnapshot
} from './mobile-computer-update-operations'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobileComputerAppUpdate({
  client,
  computerName
}: {
  client: RpcClient
  computerName: string
}) {
  const [snapshot, setSnapshot] = useState<MobileAppUpdateSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [installVersion, setInstallVersion] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const writing = useRef(false)
  const status = snapshot?.status
  const processing =
    status?.state === 'checking' || status?.state === 'downloading' || status?.installing === true

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function refresh() {
      try {
        const value = desktopAppUpdateStatus.interpret(await desktopAppUpdateStatus.request(client))
        if (active && !writing.current) {
          setSnapshot(value)
        }
      } catch (failure) {
        if (active && !writing.current) {
          setError(failure instanceof Error ? failure.message : 'Could not read update status.')
        }
      } finally {
        if (active && processing) {
          timer = setTimeout(() => void refresh(), 1_500)
        }
      }
    }
    if (processing) {
      timer = setTimeout(() => void refresh(), 1_500)
    } else if (!snapshot) {
      void refresh()
    }
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [client, processing, snapshot === null])

  async function run(action: 'check' | 'download' | 'install', expectedVersion?: string) {
    if (writing.current || client.getState() !== 'connected') {
      return
    }
    writing.current = true
    setBusy(true)
    setError('')
    setNotice('')
    const options = { failWhenDisconnected: true }
    try {
      if (action === 'install') {
        const latest = desktopAppUpdateStatus.interpret(
          await desktopAppUpdateStatus.request(client)
        )
        if (
          !latest.support.automatic ||
          latest.status.version !== expectedVersion ||
          (latest.status.state !== 'downloaded' && latest.status.retryAction !== 'install')
        ) {
          setSnapshot(latest)
          throw new Error(
            'The staged update changed. Review it before restarting the computer’s app.'
          )
        }
        const accepted = desktopAppUpdateInstall.interpret(
          await desktopAppUpdateInstall.request(client, null, options)
        )
        setNotice(
          `Restart requested to install Quirky ${accepted.targetVersion}. Reconnect to confirm the version.`
        )
      } else if (action === 'check') {
        setSnapshot(
          desktopAppUpdateCheck.interpret(await desktopAppUpdateCheck.request(client, {}, options))
        )
      } else {
        setSnapshot(
          desktopAppUpdateDownload.interpret(
            await desktopAppUpdateDownload.request(client, null, options)
          )
        )
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'The computer did not accept the update request.'
      )
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  const version = status?.version
  const canInstall =
    version && (status?.state === 'downloaded' || status?.retryAction === 'install')
  const canDownload = status?.state === 'available'
  const detail =
    status?.state === 'checking'
      ? 'Checking for updates…'
      : status?.state === 'downloading'
        ? `Downloading ${version ?? 'update'} (${Math.round(status.percent ?? 0)}%)…`
        : status?.installing
          ? 'Preparing to restart…'
          : canInstall
            ? `${version} downloaded`
            : canDownload
              ? `Quirky ${version} is available`
              : status?.state === 'not-available'
                ? 'Quirky is up to date.'
                : status?.state === 'error'
                  ? status.message
                  : snapshot
                    ? `Quirky ${snapshot.appVersion}`
                    : 'Reading update status…'
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        Quirky on this computer
      </Text>
      <Text style={styles.secondary}>{detail}</Text>
      {snapshot && !snapshot.support.automatic ? (
        <Text style={styles.secondary}>Update this installation on the computer.</Text>
      ) : null}
      {!processing && !notice && (snapshot?.support.automatic || error) ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={[styles.button, busy && styles.disabled]}
          onPress={() => {
            if (canInstall) {
              setInstallVersion(version)
            } else {
              void run(canDownload ? 'download' : 'check')
            }
          }}
        >
          <Text style={styles.buttonLabel}>
            {canInstall
              ? 'Install and restart'
              : canDownload
                ? 'Download update'
                : 'Check for updates'}
          </Text>
        </Pressable>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.secondary}>
          {notice}
        </Text>
      ) : null}
      <ConfirmModal
        visible={installVersion != null}
        title="Restart Quirky to update?"
        message={`${computerName} will disconnect while Quirky installs ${installVersion ?? ''}.`}
        confirmLabel="Install and restart"
        onConfirm={() => {
          if (installVersion) {
            void run('install', installVersion)
          }
          setInstallVersion(null)
        }}
        onCancel={() => setInstallVersion(null)}
      />
    </View>
  )
}
