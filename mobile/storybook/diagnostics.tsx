import { useEffect, useRef, useState } from 'react'
import { ConnectionDiagnosticsScreen } from '../src/diagnostics/connection-diagnostics-screen'
import type { DiagnosticsDeviceOperations } from '../src/diagnostics/diagnostics-device-operations'
import {
  TroubleshootView,
  type CheckResult,
  type DiagnosticStatus
} from '../src/diagnostics/troubleshoot-view'
import { EditHostView } from '../src/settings/EditHostView'
import { displayHostEndpoint } from '../src/transport/host-endpoint'
import { resolveHostEndpointEdit } from '../src/transport/host-endpoint-edit'
import type { ConnectionLogEntry } from '../src/transport/types'

const host = {
  id: 'studio-mac',
  name: 'Studio Mac',
  endpoint: 'ws://studio-mac.example:6768',
  personalName: ''
}
const editHostError = 'Could not save host changes. Try again.'
const pairedChecks: CheckResult[] = [{ label: 'Paired hosts', status: 'pass', detail: '1 paired' }]
const completedChecks: CheckResult[] = [
  ...pairedChecks,
  { label: 'Internet', status: 'warn', detail: 'Unexpected response' },
  { label: host.name, status: 'fail', detail: 'Cannot reach studio-mac.example:6768' },
  { label: 'Platform', status: 'pass', detail: 'web' }
]
const emptyChecks: CheckResult[] = []
const emptyEntries: readonly ConnectionLogEntry[] = []
const openedSocket: ConnectionLogEntry = {
  id: 'dial',
  ts: Date.UTC(2026, 0, 15, 14, 30),
  level: 'info',
  message: 'Opening WebSocket',
  detail: host.endpoint,
  path: 'lan'
}
const reconnectingEntries: readonly ConnectionLogEntry[] = [
  openedSocket,
  {
    id: 'timeout',
    ts: openedSocket.ts + 4000,
    level: 'error',
    message: 'WebSocket connect timeout',
    code: 'connect-timeout',
    path: 'lan'
  },
  {
    id: 'retry',
    ts: openedSocket.ts + 4010,
    level: 'warn',
    message: 'Retry scheduled',
    code: 'retry-scheduled',
    path: 'lan'
  }
]
const connectedEntries: readonly ConnectionLogEntry[] = [
  openedSocket,
  {
    id: 'connected',
    ts: openedSocket.ts + 180,
    level: 'success',
    message: 'Authenticated',
    code: 'direct-connected',
    path: 'lan'
  }
]

function NetworkDiagnostics({
  state,
  selectedHost = host,
  onBack
}: {
  state: string
  selectedHost?: typeof host
  onBack: () => void
}) {
  const copiedReport = useRef('')
  const hasHost = state !== 'network-no-host'
  const connected = state === 'network-connected'
  const reconnecting = state === 'network-reconnecting'
  const connectionState = connected ? 'connected' : reconnecting ? 'reconnecting' : 'disconnected'
  const entries = connected
    ? selectedHost.endpoint === host.endpoint
      ? connectedEntries
      : [{ ...openedSocket, detail: selectedHost.endpoint }, ...connectedEntries.slice(1)]
    : reconnecting
      ? reconnectingEntries
      : emptyEntries
  const device: DiagnosticsDeviceOperations = {
    async report() {
      return {
        report: [selectedHost.name, connectionState, ...entries.map((entry) => entry.message)].join(
          '\n'
        ),
        appVersion: '0.0.0-storybook',
        platform: 'web'
      }
    }
  }

  return (
    <ConnectionDiagnosticsScreen
      device={hasHost ? device : null}
      host={hasHost ? selectedHost : null}
      state={connectionState}
      reconnectAttempts={reconnecting ? 2 : 0}
      activePath={connected ? 'lan' : undefined}
      entries={entries}
      writeClipboard={async (report) => {
        copiedReport.current = report
      }}
      onBack={onBack}
    />
  )
}

function EditHostScene({ state }: { state: string }) {
  const fails = state === 'edit-host-save-failure'
  const [name, setName] = useState('Studio workstation')
  const [address, setAddress] = useState(
    state === 'edit-host-invalid' ? 'studio-mac.example:99999' : 'studio-workstation.example:6768'
  )
  const [saveError, setSaveError] = useState<string | null>(fails ? editHostError : null)
  const [savedHost, setSavedHost] = useState(host)
  const [editing, setEditing] = useState(true)
  const endpointEdit = resolveHostEndpointEdit(savedHost.endpoint, address)
  const canSave =
    endpointEdit.kind !== 'invalid' &&
    (name.trim() !== savedHost.personalName || endpointEdit.kind === 'changed')

  if (!editing) {
    return (
      <NetworkDiagnostics
        state="network-connected"
        selectedHost={savedHost}
        onBack={() => {
          setName(savedHost.personalName)
          setAddress(displayHostEndpoint(savedHost.endpoint))
          setSaveError(null)
          setEditing(true)
        }}
      />
    )
  }

  return (
    <EditHostView
      host={{ lastKnownMachineName: host.name }}
      loadError={null}
      name={name}
      address={address}
      endpointEdit={endpointEdit}
      saveError={saveError}
      saving={false}
      canSave={canSave}
      onNameChange={(value) => {
        setName(value)
        setSaveError(null)
      }}
      onAddressChange={(value) => {
        setAddress(value)
        setSaveError(null)
      }}
      onSave={() => {
        if (endpointEdit.kind !== 'invalid') {
          if (fails) {
            setSaveError(editHostError)
          } else {
            const personalName = name.trim()
            setSavedHost({
              ...savedHost,
              personalName,
              name: personalName || host.name,
              endpoint: endpointEdit.endpoint
            })
            setEditing(false)
          }
        }
      }}
      onBack={() => setEditing(false)}
    />
  )
}

function DiagnosticsScene({ state, onBack }: { state: string; onBack?: () => void }) {
  const initialNetwork = state.startsWith('network-') ? state : null
  const initialStatus =
    state === 'checks-running' ? 'running' : state === 'check-results' ? 'done' : 'idle'
  const [network, setNetwork] = useState(initialNetwork)
  const [status, setStatus] = useState<DiagnosticStatus>(initialStatus)
  const run = useRef<ReturnType<typeof setTimeout> | null>(null)

  function cancelRun() {
    if (run.current !== null) {
      clearTimeout(run.current)
      run.current = null
    }
  }

  useEffect(() => cancelRun, [])

  if (network) {
    return <NetworkDiagnostics state={network} onBack={() => setNetwork(null)} />
  }

  return (
    <TroubleshootView
      diagnosticStatus={status}
      checks={
        status === 'done' ? completedChecks : status === 'running' ? pairedChecks : emptyChecks
      }
      runDiagnostics={() => {
        setStatus('running')
        run.current = setTimeout(() => {
          run.current = null
          setStatus('done')
        }, 600)
      }}
      onBack={() => {
        cancelRun()
        if (onBack && !initialNetwork) {
          onBack()
          return
        }
        setStatus(initialStatus)
        setNetwork(initialNetwork)
      }}
      onConnectionLog={() => setNetwork('network-reconnecting')}
    />
  )
}

export default function Diagnostics({ state, onBack }: { state: string; onBack?: () => void }) {
  return state.startsWith('edit-host') ? (
    <EditHostScene key={state} state={state} />
  ) : (
    <DiagnosticsScene key={state} state={state} onBack={onBack} />
  )
}
