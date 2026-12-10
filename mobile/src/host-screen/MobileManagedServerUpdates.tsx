import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ConfirmModal } from '../components/ConfirmModal'
import type { RpcClient } from '../transport/rpc-client'
import {
  desktopManagedServersList,
  desktopManagedServerStatus,
  desktopManagedServerUpdate,
  type MobileManagedServerStatus
} from './mobile-computer-update-operations'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'

export function MobileManagedServerUpdates({ client }: { client: RpcClient }) {
  const [servers, setServers] = useState<{ id: string; name: string }[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void desktopManagedServersList
      .request(client)
      .then((reply) => {
        if (active) {
          setServers(desktopManagedServersList.interpret(reply).servers)
        }
      })
      .catch((failure: unknown) => {
        if (active) {
          setError(failure instanceof Error ? failure.message : 'Could not list managed servers.')
        }
      })
    return () => {
      active = false
    }
  }, [client])
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        Managed servers
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {!servers && !error ? <Text style={styles.secondary}>Reading managed servers…</Text> : null}
      {servers?.length === 0 ? (
        <Text style={styles.secondary}>This computer has no managed servers.</Text>
      ) : null}
      {servers?.map(({ id, name }) => (
        <ManagedServerUpdate key={id} id={id} name={name} client={client} />
      ))}
    </View>
  )
}

function ManagedServerUpdate({
  id,
  name,
  client
}: {
  id: string
  name: string
  client: RpcClient
}) {
  const [status, setStatus] = useState<MobileManagedServerStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmVersion, setConfirmVersion] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const lock = useRef(false)

  async function act(expectedVersion?: string) {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError('')
    setMessage('')
    const options = { failWhenDisconnected: true, timeoutMs: 30_000 }
    try {
      const current = desktopManagedServerStatus.interpret(
        await desktopManagedServerStatus.request(client, { selector: id }, options)
      )
      setStatus(current)
      if (expectedVersion) {
        if (current.environmentId !== id || current.availableUpdate !== expectedVersion) {
          throw new Error('The recommended server update changed. Review it before trying again.')
        }
        const result = desktopManagedServerUpdate.interpret(
          await desktopManagedServerUpdate.request(
            client,
            { selector: id },
            {
              ...options,
              timeoutMs: 600_000
            }
          )
        )
        if (result.outcome === 'deferred') {
          setMessage(
            result.reason ?? 'The computer deferred the update. Review it on the computer.'
          )
          return
        }
        setMessage(
          result.activeVersion
            ? `Server is running ${result.activeVersion}.`
            : 'The computer confirmed the update.'
        )
        setStatus(null)
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the server.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <View style={styles.item}>
      <Text style={styles.heading}>{name}</Text>
      {status ? (
        <Text style={styles.secondary}>
          {status.activeAppVersion ?? status.activeVersion ?? 'Version unknown'}
          {status.availableUpdate
            ? ` · ${status.availableUpdate} available`
            : ' · No update reported'}
        </Text>
      ) : null}
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          style={[styles.button, busy && styles.disabled]}
          onPress={() => void act()}
        >
          <Text style={styles.buttonLabel}>{busy ? 'Working…' : 'Check server'}</Text>
        </Pressable>
        {status?.availableUpdate ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={[styles.button, busy && styles.disabled]}
            onPress={() => setConfirmVersion(status.availableUpdate ?? null)}
          >
            <Text style={styles.buttonLabel}>Update server</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {message || status?.deferredUpdate ? (
        <Text accessibilityLiveRegion="polite" style={styles.secondary}>
          {message || status?.deferredUpdate?.reason}
        </Text>
      ) : null}
      <ConfirmModal
        visible={confirmVersion != null}
        title={`Update ${name}?`}
        message={`Install ${confirmVersion ?? ''}. Quirky will defer if it cannot restart the server safely.`}
        confirmLabel="Update server"
        onConfirm={() => {
          if (confirmVersion) {
            void act(confirmVersion)
          }
          setConfirmVersion(null)
        }}
        onCancel={() => setConfirmVersion(null)}
      />
    </View>
  )
}
