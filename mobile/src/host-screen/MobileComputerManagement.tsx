import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from '../../../src/shared/agent-cli-update'
import { MANAGED_SERVER_RUNTIME_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import {
  MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY,
  MOBILE_HOST_UPDATES_RUNTIME_CAPABILITY,
  MOBILE_MCP_SERVERS_RUNTIME_CAPABILITY,
  MOBILE_PLUGIN_PANELS_CAPABILITY,
  MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY
} from '../../../src/shared/mobile-runtime-capabilities'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../src/shared/remote-server-update'
import { BottomDrawer } from '../components/BottomDrawer'
import { useHostClient } from '../transport/host-client-hooks'
import { MobileComputerAppUpdate } from './MobileComputerAppUpdate'
import { MobileComputerAgentUpdates } from './MobileComputerAgentUpdates'
import { MobileManagedServerUpdates } from './MobileManagedServerUpdates'
import { MobileProjectAdmission } from './MobileProjectAdmission'
import { computerMaintenanceStyles as styles } from './computer-maintenance-styles'
import { MobileHostToolControl } from './MobileHostToolControl'

export function MobileComputerManagement({
  hostId,
  name,
  version,
  capabilities
}: {
  hostId: string
  name: string
  version: string | null
  capabilities: readonly string[]
}) {
  const { client, state } = useHostClient(hostId)
  const [addProject, setAddProject] = useState(false)
  const [projectBusy, setProjectBusy] = useState(false)
  const [status, setStatus] = useState('')
  const updatedHost = capabilities.includes(MOBILE_HOST_UPDATES_RUNTIME_CAPABILITY)
  const updatesAllowed =
    updatedHost && capabilities.includes(MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY)
  const canAddProject = capabilities.includes(MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY)
  if (!client || state !== 'connected') {
    return <Text style={styles.secondary}>Connect to manage projects and updates.</Text>
  }
  return (
    <>
      {updatesAllowed && capabilities.includes(REMOTE_SERVER_UPDATE_CAPABILITY) ? (
        <MobileComputerAppUpdate client={client} computerName={name} />
      ) : (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>
            Quirky on this computer
          </Text>
          <Text style={styles.secondary}>{version ? `Quirky ${version}` : 'Version unknown'}</Text>
          <Text style={styles.secondary}>
            {updatedHost && !updatesAllowed
              ? 'To update from this phone, enable updates from paired phones in Quirky Settings → Mobile on the computer.'
              : 'Update this installation on the computer.'}
          </Text>
        </View>
      )}
      {canAddProject ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>
            Projects
          </Text>
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() => setAddProject(true)}
          >
            <Text style={styles.buttonLabel}>Add project</Text>
          </Pressable>
          {status ? (
            <Text accessibilityLiveRegion="polite" style={styles.secondary}>
              {status}
            </Text>
          ) : null}
        </View>
      ) : null}
      {capabilities.includes(AGENT_CLI_UPDATE_RUNTIME_CAPABILITY) ? (
        <MobileComputerAgentUpdates
          key={hostId}
          client={client}
          computerName={name}
          updatesAllowed={updatesAllowed}
        />
      ) : null}
      {updatesAllowed && capabilities.includes(MANAGED_SERVER_RUNTIME_CAPABILITY) ? (
        <MobileManagedServerUpdates client={client} />
      ) : null}
      {capabilities.includes(MOBILE_MCP_SERVERS_RUNTIME_CAPABILITY) ? (
        <MobileHostToolControl key={`${hostId}:mcp`} hostId={hostId} tool="mcp" />
      ) : null}
      {capabilities.includes(MOBILE_PLUGIN_PANELS_CAPABILITY) ? (
        <MobileHostToolControl key={`${hostId}:plugins`} hostId={hostId} tool="plugins" />
      ) : null}
      {addProject && canAddProject ? (
        <BottomDrawer
          visible
          onClose={() => {
            if (!projectBusy) {
              setAddProject(false)
            }
          }}
        >
          <MobileProjectAdmission
            client={client}
            onBusyChange={setProjectBusy}
            onAdded={(project) => {
              setStatus(`Added ${project.displayName}.`)
              setAddProject(false)
            }}
          />
        </BottomDrawer>
      ) : null}
    </>
  )
}
