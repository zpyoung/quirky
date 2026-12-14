import { projectAlert } from '../../shared/plugins/plugin-workflows'
import { alertAudience } from './plugin-device-grants'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { operationDigest } from './plugin-workflow-store'

export type DispatchProjectAlert = (input: {
  pluginId: string
  title: string
  body: string
  desktop: boolean
  mobile: boolean
  visibleTo: (deviceId: string) => boolean
}) => Promise<{ delivered: boolean }>

export async function sendProjectAlert(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  call: (method: string, input: unknown) => Promise<unknown>,
  check: () => void,
  dispatch?: DispatchProjectAlert
) {
  const { lease, ...payload } = projectAlert.parse(input)
  const { projectKey, operationId, title, body, to } = payload
  const permitted = () => {
    check()
    if (
      !plugin.projectScopes?.includes(projectKey) ||
      plugin.manifest.requires?.projectAlerts !== 1 ||
      !plugin.manifest.capabilities.some((c) => c.kind === 'projectAlerts:send')
    ) {
      throw new Error('scope_denied')
    }
  }
  permitted()
  if (!dispatch) {
    throw new Error('unsupported_contract')
  }
  const request = {
    kind: 'projectAlerts.send',
    operationId,
    lease,
    digest: operationDigest(payload)
  }
  const prior = await call('authorize', request)
  permitted()
  if (prior) {
    return prior
  }
  const result = await dispatch({
    pluginId: plugin.pluginKey,
    title,
    body,
    desktop: to.includes('desktop'),
    mobile: to.includes('mobile'),
    visibleTo: alertAudience(plugin.pluginKey, projectKey, permitted)
  })
  permitted()
  return call('complete', { ...request, result })
}
