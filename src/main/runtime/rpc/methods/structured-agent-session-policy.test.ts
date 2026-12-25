import { afterEach, describe, expect, it } from 'vitest'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../shared/protocol-version'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/electron-remote-runtime-client-capabilities'
import { pluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../renderer/src/web/web-runtime-client-capabilities'
import {
  clientReadsOptionsWithoutModel,
  clientReadsStructuredSessionAgent,
  createSupportFollowsHostSetting,
  installPluginAgentDriverSource,
  structuredAgentsReadBy,
  clientRendersStructuredAgent,
  supportsStructuredAgentSessions
} from './structured-agent-session-policy'

const CAPABLE = [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]

describe('Pi audience in a registered-agents client', () => {
  const registered = [...CAPABLE, STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]

  it('keeps Pi out of tab and restart audiences until the dialog shape is advertised', () => {
    expect(clientRendersStructuredAgent(registered, 'pi')).toBe(false)
    expect(clientRendersStructuredAgent(registered, 'grok')).toBe(true)
    const audience = structuredAgentsReadBy(
      { clientKind: 'runtime', clientCapabilities: registered },
      ['codex', 'grok', 'pi']
    )
    expect(audience?.('pi')).toBe(false)
    expect(audience?.('grok')).toBe(true)
    expect(
      structuredAgentsReadBy(
        {
          clientKind: 'runtime',
          clientCapabilities: [...registered, PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY]
        },
        ['codex', 'grok', 'pi']
      )
    ).toBeUndefined()
  })
})

describe('plugin agent audience', () => {
  const agent = pluginAgentId('local.pi-bolt', 'pi-bolt')
  const registered = [...CAPABLE, STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]
  const dialogs = [...registered, PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY]
  const reads = (clientCapabilities: readonly string[]) =>
    clientReadsStructuredSessionAgent({ clientKind: 'runtime', clientCapabilities }, agent)

  afterEach(() => installPluginAgentDriverSource(() => undefined))

  it('is hidden from a client that only reads the built-in engines', () => {
    installPluginAgentDriverSource(() => 'acp')
    expect(reads(CAPABLE)).toBe(false)
    expect(clientRendersStructuredAgent(CAPABLE, agent)).toBe(false)
    expect(reads(registered)).toBe(true)
  })

  it('needs Pi dialogs when it is driven over Pi RPC', () => {
    installPluginAgentDriverSource((id) => (id === agent ? 'pi-rpc' : undefined))
    expect(reads(registered)).toBe(false)
    expect(reads(dialogs)).toBe(true)
  })

  it('needs Pi dialogs while its driver is not known', () => {
    expect(reads(registered)).toBe(false)
    expect(reads(dialogs)).toBe(true)
  })

  it('is read by the host itself', () => {
    expect(clientReadsStructuredSessionAgent({ clientKind: undefined }, agent)).toBe(true)
  })

  it('leaves any other registered id readable as before', () => {
    expect(reads(CAPABLE)).toBe(false)
    expect(
      clientReadsStructuredSessionAgent(
        { clientKind: 'runtime', clientCapabilities: CAPABLE },
        'grok'
      )
    ).toBe(true)
  })
})

describe('supportsStructuredAgentSessions', () => {
  it.each(['runtime', 'mobile'] as const)(
    'admits a %s client that advertises the capability',
    (clientKind) => {
      expect(supportsStructuredAgentSessions({ clientKind, clientCapabilities: CAPABLE })).toBe(
        true
      )
    }
  )

  it('admits a capability-less in-process caller, which negotiates nothing', () => {
    expect(
      supportsStructuredAgentSessions({ clientKind: undefined, clientCapabilities: undefined })
    ).toBe(true)
  })

  it.each(['runtime', 'mobile'] as const)(
    'refuses a %s client that did not advertise the capability',
    (clientKind) => {
      expect(supportsStructuredAgentSessions({ clientKind, clientCapabilities: [] })).toBe(false)
      expect(supportsStructuredAgentSessions({ clientKind, clientCapabilities: undefined })).toBe(
        false
      )
    }
  )
})

// Both draw chats with the desktop's renderer, so a host must refuse neither what it lists.
describe.each([
  ['desktop', ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES],
  ['browser', WEB_RUNTIME_CLIENT_CAPABILITIES]
] as const)('a paired %s', (_client, clientCapabilities) => {
  const context = { clientKind: 'runtime', clientCapabilities } as const

  it('is admitted to chats, model-less ones included', () => {
    expect(supportsStructuredAgentSessions(context)).toBe(true)
    expect(clientReadsOptionsWithoutModel(context)).toBe(true)
  })

  it.each([
    'claude',
    'codex',
    'grok',
    'pi',
    'kimi',
    'copilot',
    'cursor',
    'hermes',
    'mercury-supervisor',
    pluginAgentId('local.pi-bolt', 'pi-bolt')
  ])('reads a %s chat', (agent) => {
    expect(clientRendersStructuredAgent(clientCapabilities, agent)).toBe(true)
  })
})

describe('createSupportFollowsHostSetting', () => {
  it.each(['runtime', 'mobile'] as const)(
    'leaves a %s client that picks its own launch mode to capability alone',
    (clientKind) => {
      expect(
        createSupportFollowsHostSetting({
          clientKind,
          clientCapabilities: [...CAPABLE, STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY]
        })
      ).toBe(false)
    }
  )

  it.each(['runtime', 'mobile'] as const)(
    'answers a %s client that leaves the mode to the host with the host setting',
    (clientKind) => {
      expect(createSupportFollowsHostSetting({ clientKind, clientCapabilities: CAPABLE })).toBe(
        true
      )
    }
  )

  it('leaves an in-process caller, the same build as the host, to capability alone', () => {
    expect(
      createSupportFollowsHostSetting({ clientKind: undefined, clientCapabilities: undefined })
    ).toBe(false)
  })
})
