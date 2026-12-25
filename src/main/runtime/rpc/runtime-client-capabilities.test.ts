import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_RUNTIME_CAPABILITIES } from '../../../shared/agent-session-runtime-capabilities'
import {
  AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY,
  AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY,
  AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
} from '../../../shared/native-chat-shared-skills'
import { DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES } from '../../../shared/desktop-browser-bridge-client-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime-client-capabilities'
import { WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY } from '../../../shared/workspace-unread-raise-capability'
import { parseRuntimeClientCapabilities } from './runtime-client-capabilities'

describe('parseRuntimeClientCapabilities', () => {
  it('accepts a bounded string array', () => {
    expect(parseRuntimeClientCapabilities(['session-tabs.close-intent.v1', 'future.v1'])).toEqual([
      'session-tabs.close-intent.v1',
      'future.v1'
    ])
  })

  it.each([
    undefined,
    'session-tabs.close-intent.v1',
    [7],
    [''],
    ['x'.repeat(129)],
    Array.from({ length: 65 }, () => 'future.v1')
  ])('rejects malformed or oversized capability input', (value) => {
    expect(parseRuntimeClientCapabilities(value)).toEqual([])
  })

  // a host drops the whole list when it is too long, so every feature behind it stops at once
  it.each([
    ['desktop', ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES],
    ['desktop browser bridge', DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES]
  ])('accepts everything the %s socket declares', (_socket, additional) => {
    // QUIRKY_SIDEBAR_INPUTS=main builds declare one more than this test build does.
    const declared = remoteRuntimeClientCapabilities([
      ...additional,
      WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY
    ])
    expect(parseRuntimeClientCapabilities(declared)).toEqual(declared)
  })
})

describe('shared skill capabilities', () => {
  it('keeps the two ids a client declares', () => {
    const declared = [
      AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY,
      AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
    ]
    expect(parseRuntimeClientCapabilities(declared)).toEqual(declared)
  })

  it('advertises the host capability, and never the client-declared ones', () => {
    expect(AGENT_SESSION_RUNTIME_CAPABILITIES).toContain(
      AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY
    )
    expect(AGENT_SESSION_RUNTIME_CAPABILITIES).not.toContain(
      AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY
    )
    expect(AGENT_SESSION_RUNTIME_CAPABILITIES).not.toContain(
      AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
    )
  })
})
