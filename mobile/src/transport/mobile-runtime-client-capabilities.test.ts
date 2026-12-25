import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SWITCH_ITEM_CAPABILITY,
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../src/shared/protocol-version'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import { AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-agent-data'
import {
  AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-view-reply-capabilities'
import { AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-optional-model-capability'
import { ASK_SURFACE_CLIENT_CAPABILITY } from '../../../src/shared/fork-ask-question-tool/ask-question-capability'
import {
  AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY,
  AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY,
  AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
} from '../../../src/shared/native-chat-shared-skills'
import {
  PLUGIN_AGENTS_CLIENT_CAPABILITY,
  PLUGIN_AGENTS_RUNTIME_CAPABILITY
} from '../../../src/shared/structured-agent-session-surface-capabilities'
import {
  MOBILE_RUNTIME_CLIENT_CAPABILITIES,
  mobileRuntimeClientCapabilityUpdateParams
} from './mobile-runtime-client-capabilities'

/** Mirrors the host's `parseRuntimeClientCapabilities`, which returns an EMPTY list — silently
 *  dropping every capability, not just the excess — when the array is longer than this or any
 *  entry is longer than 128 chars. Growing past it would look exactly like an old client. */
const HOST_CAPABILITY_LIMIT = 64
const HOST_CAPABILITY_NAME_LIMIT = 128

describe('mobile runtime client capabilities', () => {
  it('advertises structured agent sessions, the Claude lane, and the turn item', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toEqual(
      expect.arrayContaining([
        STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
        CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        AGENT_SESSION_TURN_ITEM_CAPABILITY,
        SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY
      ])
    )
  })

  it('draws the switch item, and claims no host capability', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(AGENT_SESSION_SWITCH_ITEM_CAPABILITY)
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY
    )
  })

  it('draws the shared skill catalog and the Used skill row, and claims no host capability', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toEqual(
      expect.arrayContaining([
        AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY,
        AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
      ])
    )
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY
    )
  })

  it('reads every agent the host registers, Pi dialogs included', () => {
    // Why: without these the host retitles Grok, OpenCode, OMP and Pi chat tabs "Update to view".
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toEqual(
      expect.arrayContaining([
        STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
        PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
      ])
    )
  })

  it('reads plugin agent icons and details, and claims no host capability', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(PLUGIN_AGENTS_CLIENT_CAPABILITY)
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(PLUGIN_AGENTS_RUNTIME_CAPABILITY)
  })

  it('reads agent data, so the host sends it', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY)
  })

  it('draws a decision card with its controls, and claims no host capability', () => {
    // Why: without it the host sends every decision as a read-only summary.
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(
      AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY
    )
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).not.toContain(
      AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
    )
  })

  it('reads an options report with no model', () => {
    // Why: without it the host refuses `agentSession.options` for OMP and model-less chats at rest.
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(
      AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY
    )
  })

  it('advertises agent.launch so the host may answer a create with either surface', () => {
    // Why: `supportsAgentLaunch` refuses the method outright unless the client claims it, so
    // without this every mobile create with an agent stays a terminal no matter the user default.
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(AGENT_LAUNCH_RUNTIME_CAPABILITY)
  })

  it('claims an ask surface so the host counts the phone as an owner that can show a card', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(ASK_SURFACE_CLIENT_CAPABILITY)
  })

  it('reads an early launch tab as not started and a closed one as stopped', () => {
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toEqual(
      expect.arrayContaining([
        AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY,
        AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY
      ])
    )
  })

  it('reads chat rows as Chat, so the host sends the chat marker', () => {
    // Why: without it the host strips `chatProvider` and the phone shows a Chat as its engine.
    expect(MOBILE_RUNTIME_CLIENT_CAPABILITIES).toContain(CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY)
  })

  it('stays inside the bounds the host parses, which fail closed to no capabilities at all', () => {
    // With client-hosted rows on, the phone sends one more than the constant holds.
    const { clientCapabilities: longest } = mobileRuntimeClientCapabilityUpdateParams(true)
    expect(longest.length).toBeLessThanOrEqual(HOST_CAPABILITY_LIMIT)
    for (const capability of longest) {
      expect(capability.length).toBeGreaterThan(0)
      expect(capability.length).toBeLessThanOrEqual(HOST_CAPABILITY_NAME_LIMIT)
    }
  })

  it('advertises each capability once so duplicates cannot consume the budget', () => {
    expect(new Set(MOBILE_RUNTIME_CLIENT_CAPABILITIES).size).toBe(
      MOBILE_RUNTIME_CLIENT_CAPABILITIES.length
    )
  })
})
