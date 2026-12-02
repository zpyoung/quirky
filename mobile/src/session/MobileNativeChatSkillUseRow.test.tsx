import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'
import type { RpcClient } from '../transport/rpc-client'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { readMobileSkillFile } from './mobile-native-chat-skill-file-read'
import { MobileNativeChatSkillFileSheet } from './MobileNativeChatSkillFileSheet'
import { MobileNativeChatSkillFileSheetContext } from './mobile-native-chat-skill-file-sheet-context'
import { MobileNativeChatSkillUseRow } from './MobileNativeChatSkillUseRow'

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: 'Text',
  View: 'View',
  useWindowDimensions: () => ({ width: 390, height: 800 })
}))

vi.mock('lucide-react-native', () => ({
  ChevronRight: 'ChevronRight',
  Sparkles: 'Sparkles',
  X: 'X'
}))

vi.mock('../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))

vi.mock('./mobile-native-chat-skill-file-read', () => ({ readMobileSkillFile: vi.fn() }))

const readSkill = vi.mocked(readMobileSkillFile)
const client: RpcClient = Object.create(null)
const source = { client, sessionId: 'chat-1' }

const picked: AgentJournalSkillUseItem = {
  kind: 'skill-use',
  name: 'quirk:brainstorming',
  path: '/plugins/quirk/skills/brainstorming/SKILL.md',
  source: { kind: 'plugin', label: 'quirk' },
  origin: 'picked'
}

describe('MobileNativeChatSkillUseRow', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    readSkill.mockReset()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  async function render(use: AgentJournalSkillUseItem): Promise<void> {
    await act(async () => {
      renderer = create(
        createElement(
          MobileNativeChatSkillFileSheetContext.Provider,
          { value: (props) => createElement(MobileNativeChatSkillFileSheet, props) },
          createElement(
            MobileNativeChatItemSourceContext.Provider,
            { value: source },
            createElement(MobileNativeChatSkillUseRow, { use })
          )
        )
      )
    })
  }

  function drawn(): string {
    return JSON.stringify(renderer!.toJSON())
  }

  async function open(): Promise<void> {
    await act(async () =>
      renderer!.root
        .findByProps({
          accessibilityRole: 'button',
          accessibilityHint: "Opens the skill's SKILL.md"
        })
        .props.onPress()
    )
  }

  it('shows the skill and its source for a skill the owner picked', async () => {
    await render(picked)
    expect(drawn()).toContain('Used skill ')
    expect(drawn()).toContain('quirk:brainstorming')
    expect(drawn()).toContain('"quirk"')
    expect(drawn()).not.toContain("agent's choice")
  })

  it("marks a skill the agent chose as the agent's choice", async () => {
    await render({ ...picked, name: 'systematic-debugging', origin: 'agent', source: undefined })
    expect(drawn()).toContain("agent's choice")
  })

  it('opens the skill file the host lists, with a notice when it was cut short', async () => {
    readSkill.mockResolvedValue({ kind: 'ready', content: '# Brainstorming', truncated: true })
    await render(picked)
    await open()
    expect(readSkill).toHaveBeenCalledWith(source, picked.path)
    expect(drawn()).toContain('# Brainstorming')
    expect(drawn()).toContain('Showing the start of this file.')
  })

  it('says the skill is gone when the host no longer lists it', async () => {
    readSkill.mockResolvedValue({ kind: 'not-found' })
    await render(picked)
    await open()
    expect(drawn()).toContain('This skill is no longer available')
  })

  it('offers another try when the host cannot be reached', async () => {
    readSkill.mockResolvedValueOnce({ kind: 'unreachable' })
    readSkill.mockResolvedValueOnce({ kind: 'ready', content: 'body', truncated: false })
    await render(picked)
    await open()
    expect(drawn()).toContain("Couldn't read this skill from the host.")
    await act(async () =>
      renderer!.root.findByProps({ children: 'Try again' }).parent!.props.onPress()
    )
    expect(drawn()).toContain('body')
    expect(readSkill).toHaveBeenCalledTimes(2)
  })
})
