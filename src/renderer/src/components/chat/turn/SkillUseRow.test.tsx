// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalSkillUseItem } from '../../../../../shared/agent-session-skill-use-item'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { RenderItemOf } from '../chat-turns'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))

vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))

import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { SkillUseRow } from './SkillUseRow'

afterEach(() => {
  cleanup()
  mocks.call.mockReset()
})

const TARGET: RuntimeClientTarget = { kind: 'local' }
const PATH = '/home/dev/.claude/plugins/quirk/skills/brainstorming/SKILL.md'

function skillUse(body: Partial<AgentJournalSkillUseItem> = {}): RenderItemOf<'skill-use'> {
  return {
    itemId: 'skill-use-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'skill-use',
      name: 'quirk:brainstorming',
      path: PATH,
      source: { kind: 'plugin', label: 'quirk' },
      origin: 'picked',
      ...body
    }
  }
}

function renderRow(item = skillUse()) {
  return render(<SkillUseRow item={item} sessionId="session-1" target={TARGET} />)
}

describe('SkillUseRow', () => {
  it('says which skill ran and where it comes from, when the owner picked it', () => {
    renderRow()
    const row = screen.getByRole('button', { name: /Used skill quirk:brainstorming/ })
    expect(row).toHaveTextContent('Used skill quirk:brainstorming')
    expect(row).toHaveTextContent('quirk')
    expect(row).not.toHaveTextContent("agent's choice")
  })

  it('marks a skill the agent chose on its own', () => {
    renderRow(
      skillUse({
        name: 'systematic-debugging',
        source: { kind: 'personal', label: 'Personal' },
        origin: 'agent'
      })
    )
    const row = screen.getByRole('button', { name: /Used skill systematic-debugging/ })
    expect(row).toHaveTextContent('Personal')
    expect(row).toHaveTextContent("agent's choice")
  })

  it('draws no source tag when the host reported none', () => {
    const { source: _source, ...withoutSource } = skillUse().body
    renderRow({ ...skillUse(), body: withoutSource })
    expect(screen.getByRole('button')).toHaveTextContent(/^Used skill quirk:brainstorming$/)
  })

  it('opens the SKILL.md the host reads for this chat', async () => {
    mocks.call.mockResolvedValue({
      name: 'quirk:brainstorming',
      path: PATH,
      source: { kind: 'plugin', label: 'quirk' },
      content: '---\nname: brainstorming\n---\n# Brainstorming Ideas Into Designs',
      truncated: false
    })
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /Used skill/ }))

    expect(await screen.findByText(/# Brainstorming Ideas Into Designs/)).toBeInTheDocument()
    expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.readSkillFile', {
      sessionId: 'session-1',
      path: PATH
    })
    expect(screen.getByRole('dialog')).toHaveTextContent(PATH)
    expect(screen.queryByText(/too long to show whole/)).toBeNull()
  })

  it('says when the file shown is only the start of a long SKILL.md', async () => {
    mocks.call.mockResolvedValue({
      name: 'big',
      path: PATH,
      content: 'head of the file',
      truncated: true
    })
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /Used skill/ }))

    expect(await screen.findByText('head of the file')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Showing the start of this file')
  })

  it('says the skill is no longer available once it has left the chat’s view', async () => {
    mocks.call.mockRejectedValue(
      new RuntimeRpcCallError({
        ok: false,
        id: 'r1',
        error: { code: 'not_found', message: 'not in view' },
        _meta: { runtimeId: 'rt-1' }
      })
    )
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /Used skill/ }))

    expect(await screen.findByText('This skill is no longer available')).toBeInTheDocument()
    expect(screen.queryByText(/# Brainstorming/)).toBeNull()
  })

  it('reports any other failure as a read error', async () => {
    mocks.call.mockRejectedValue(new Error('socket closed'))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /Used skill/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read this skill.')
  })
})
