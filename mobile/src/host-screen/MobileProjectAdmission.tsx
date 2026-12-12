import { randomV4Uuid } from '../platform/random-v4-uuid'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { Check, ChevronRight, Folder, FolderOpen } from 'lucide-react-native'
import { MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY } from '../../../src/shared/mobile-runtime-capabilities'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { TEXT_INPUT_FONT_SIZE } from '../platform/text-input-font-size'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import {
  mobileProjectAdd,
  mobileProjectClone,
  mobileProjectCloneCancel,
  mobileProjectCreate,
  mobileProjectCreateParent,
  mobileProjectDirectories,
  type MobileAdmittedProject
} from './mobile-project-operations'

const MODES = [
  { value: 'add', label: 'Add existing' },
  { value: 'clone', label: 'Clone' },
  { value: 'create', label: 'Create' }
] as const
const KINDS = [
  { value: 'git', label: 'Git repository' },
  { value: 'folder', label: 'Folder' }
] as const

type Mode = (typeof MODES)[number]['value']
type FolderListing = { path: string; directories: readonly string[] }

export function useMobileProjectAdmissionSupport(): boolean {
  return (
    useOptionalHostProtocolGates()?.hostCapabilities.includes(
      MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY
    ) === true
  )
}

export function MobileProjectAdmission({
  client,
  initialCloneUrl,
  onAdded,
  onBusyChange
}: {
  client: RpcClient
  initialCloneUrl?: string
  onAdded: (project: MobileAdmittedProject) => void
  onBusyChange?: (busy: boolean) => void
}) {
  useMobileColorScheme()
  const [mode, setMode] = useState<Mode>(initialCloneUrl ? 'clone' : 'add')
  const [kind, setKind] = useState<'git' | 'folder'>('git')
  const [path, setPath] = useState('')
  const [defaultParent, setDefaultParent] = useState('')
  const [name, setName] = useState('')
  const [url, setUrl] = useState(initialCloneUrl ?? '')
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const listingRequest = useRef(0)
  const task = useRef<{ operationId: string | null; client: RpcClient } | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    void mobileProjectCreateParent
      .request(client)
      .then((reply) => {
        if (mounted.current) {
          setDefaultParent(mobileProjectCreateParent.interpret(reply).parentPath)
        }
      })
      .catch(() => {})
    return () => {
      mounted.current = false
      listingRequest.current++
    }
  }, [client])

  const destination = path.trim() || (mode === 'add' ? '' : defaultParent)
  const canSubmit =
    !busy &&
    !unknown &&
    destination.startsWith('/') &&
    (mode === 'add' || (mode === 'clone' ? url.trim() !== '' : name.trim() !== ''))

  async function browse(directory: string) {
    const request = ++listingRequest.current
    setBrowsing(true)
    setError('')
    try {
      const { resolvedPath, entries } = mobileProjectDirectories.interpret(
        await mobileProjectDirectories.request(client, { path: directory })
      )
      if (mounted.current && listingRequest.current === request) {
        setListing({
          path: resolvedPath,
          directories: entries.filter((entry) => entry.isDirectory).map((entry) => entry.name)
        })
      }
    } catch (failure) {
      if (mounted.current && listingRequest.current === request) {
        setError(failure instanceof Error ? failure.message : 'Could not read this folder.')
      }
    } finally {
      if (mounted.current && listingRequest.current === request) {
        setBrowsing(false)
      }
    }
  }

  async function submit() {
    if (!canSubmit || task.current || client.getState() !== 'connected') {
      return
    }
    const operationId = mode === 'clone' ? randomV4Uuid() : null
    task.current = { client, operationId }
    onBusyChange?.(true)
    setBusy(true)
    setError('')
    setNotice('')
    const options = { failWhenDisconnected: true, timeoutMs: operationId ? 600_000 : 60_000 }
    try {
      if (operationId) {
        const result = mobileProjectClone.interpret(
          await mobileProjectClone.request(
            client,
            {
              url: url.trim(),
              destination,
              operationId
            },
            options
          )
        )
        if (!mounted.current) {
          return
        }
        if ('cancelled' in result) {
          setNotice('Clone cancelled.')
        } else {
          onAdded(result.repo)
        }
      } else {
        const result =
          mode === 'create'
            ? mobileProjectCreate.interpret(
                await mobileProjectCreate.request(
                  client,
                  { name: name.trim(), parentPath: destination, kind },
                  options
                )
              )
            : mobileProjectAdd.interpret(
                await mobileProjectAdd.request(client, { path: destination }, options)
              )
        if (mounted.current) {
          onAdded(result.repo)
        }
      }
    } catch (failure) {
      if (mounted.current) {
        if (isRpcDeliveryUnknown(failure)) {
          setUnknown(true)
          setError('The result is unknown. Check the computer’s project list before trying again.')
        } else {
          setError(
            failure instanceof Error ? failure.message : 'The computer could not add the project.'
          )
        }
      }
    } finally {
      task.current = null
      onBusyChange?.(false)
      setBusy(false)
      setCancelling(false)
    }
  }

  async function cancelClone() {
    const pending = task.current
    if (!pending?.operationId || cancelling) {
      return
    }
    setCancelling(true)
    try {
      const { cancelled } = mobileProjectCloneCancel.interpret(
        await mobileProjectCloneCancel.request(
          pending.client,
          {
            operationId: pending.operationId
          },
          { timeoutMs: 30_000, failWhenDisconnected: true }
        )
      )
      if (!cancelled && task.current === pending) {
        setNotice('The computer could not cancel this clone. Waiting for its result.')
        setCancelling(false)
      }
    } catch (failure) {
      if (task.current === pending) {
        setError(failure instanceof Error ? failure.message : 'Could not request cancellation.')
        setCancelling(false)
      }
    }
  }

  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" style={styles.title}>
        Add project
      </Text>
      <MobileSegmentedControl
        segments={MODES}
        selected={mode}
        onSelect={setMode}
        fill
        disabled={busy}
      />
      {mode === 'clone' ? (
        <TextInput
          accessibilityLabel="Repository URL"
          value={url}
          onChangeText={setUrl}
          editable={!busy}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Repository URL"
          placeholderTextColor={colors.textMuted}
          style={styles.input}
        />
      ) : mode === 'create' ? (
        <>
          <TextInput
            accessibilityLabel="Project name"
            value={name}
            onChangeText={setName}
            editable={!busy}
            placeholder="Project name"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
          />
          <MobileSegmentedControl
            segments={KINDS}
            selected={kind}
            onSelect={setKind}
            fill
            disabled={busy}
          />
        </>
      ) : null}
      <Text style={styles.hint}>
        {mode === 'add' ? 'Project folder on the computer' : 'Parent folder on the computer'}
      </Text>
      <TextInput
        accessibilityLabel="Folder path"
        value={path}
        onChangeText={setPath}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={mode === 'add' ? '/path/to/project' : defaultParent || '/path/to/projects'}
        placeholderTextColor={colors.textMuted}
        style={styles.input}
      />
      {listing ? (
        <View style={styles.directoryList}>
          <Text style={styles.hint} numberOfLines={2}>
            {listing.path}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={browsing || busy}
            style={styles.folderRow}
            onPress={() => {
              setPath(listing.path)
              setListing(null)
            }}
          >
            <Check size={16} color={colors.accent} />
            <Text style={styles.buttonText}>Use this folder</Text>
          </Pressable>
          {listing.path !== '/' ? (
            <Pressable
              accessibilityRole="button"
              disabled={browsing || busy}
              style={styles.folderRow}
              onPress={() => void browse(listing.path.replace(/\/[^/]+\/?$/, '') || '/')}
            >
              <FolderOpen size={16} color={colors.textSecondary} />
              <Text style={styles.buttonText}>Parent folder</Text>
            </Pressable>
          ) : null}
          {listing.directories.map((directory) => (
            <Pressable
              key={directory}
              accessibilityRole="button"
              disabled={browsing || busy}
              style={styles.folderRow}
              onPress={() => void browse(`${listing.path.replace(/\/$/, '')}/${directory}`)}
            >
              <Folder size={16} color={colors.textSecondary} />
              <Text style={styles.folderName} numberOfLines={1}>
                {directory}
              </Text>
              <ChevronRight size={15} color={colors.textMuted} />
            </Pressable>
          ))}
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          disabled={browsing || busy}
          style={styles.folderRow}
          onPress={() => void browse(destination || '~')}
        >
          <FolderOpen size={16} color={colors.textSecondary} />
          <Text style={styles.buttonText}>{browsing ? 'Reading folders…' : 'Browse folders'}</Text>
        </Pressable>
      )}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {notice}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {busy && mode === 'clone' ? (
          <Pressable
            accessibilityRole="button"
            disabled={cancelling}
            style={styles.folderRow}
            onPress={() => void cancelClone()}
          >
            <Text style={styles.buttonText}>{cancelling ? 'Cancelling…' : 'Cancel clone'}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={!canSubmit}
          style={[styles.primary, !canSubmit && styles.disabled]}
          onPress={() => void submit()}
        >
          <Text style={styles.primaryText}>
            {busy
              ? mode === 'clone'
                ? 'Cloning…'
                : 'Saving…'
              : mode === 'clone'
                ? 'Clone project'
                : mode === 'create'
                  ? 'Create project'
                  : 'Add project'}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  form: { gap: spacing.sm, paddingBottom: spacing.lg },
  title: { color: colors.textPrimary, fontSize: 17, fontWeight: '600' },
  hint: { color: colors.textSecondary, fontSize: typography.metaSize },
  input: {
    minHeight: 46,
    paddingHorizontal: spacing.md,
    borderRadius: radii.input,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    color: colors.textPrimary,
    fontSize: TEXT_INPUT_FONT_SIZE
  },
  directoryList: { backgroundColor: colors.bgPanel, borderRadius: radii.card, padding: spacing.sm },
  folderRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  folderName: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize },
  buttonText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  actions: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm
  },
  primary: { padding: spacing.md, backgroundColor: colors.accent, borderRadius: radii.button },
  primaryText: { color: colors.onAccent, fontSize: typography.bodySize, fontWeight: '600' },
  disabled: { opacity: 0.45 },
  error: { color: colors.statusRed, fontSize: typography.metaSize }
}))
