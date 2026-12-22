import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../shared/agent-status-child-work-evidence'
import { isSubagentBlock } from '../../shared/native-chat-types'
import {
  foldStructuredAgentSubagentRoster,
  NO_STRUCTURED_AGENT_SUBAGENT_ROSTER
} from '../../shared/structured-agent-session-subagent-roster'
import { StructuredAgentSessionOpenChildWork } from '../native-chat/agent-session-wire/structured-agent-session-open-child-work'
import {
  closePiRpcAdapterFixtures,
  feed,
  recordedFrames,
  sessionId,
  setup
} from './rpc-session-adapter.test-fixture'

afterEach(closePiRpcAdapterFixtures)

// Transcribed from the extension's source, not recorded from a live run.
const FRAMES = 'opensec-pi-subagents-0.21.1-background-run'

/** The host's own open-work set, which the idle sweep reads. */
async function harness() {
  const work = new StructuredAgentSessionOpenChildWork()
  const onChildWorkEvidence = vi.fn((id: string, evidence: AgentChildWorkEvidence[]) =>
    work.observe(id, evidence)
  )
  const h = await setup({}, undefined, { onChildWorkEvidence })
  const frames = recordedFrames(FRAMES)
  const firstRun = frames.findIndex((frame) => frame.type === 'agent_settled') + 1
  const roster = async () =>
    (await h.rig.rows()).flatMap((row) =>
      row.body.kind === 'message' ? row.body.blocks.filter(isSubagentBlock) : []
    )
  return { ...h, work, frames, firstRun, roster, onChildWorkEvidence }
}

describe('Pi subagents', () => {
  it('holds the process open for a background run until its notification', async () => {
    const h = await harness()
    await feed(h.connection, h.frames.slice(0, h.firstRun))
    expect(await h.roster()).toEqual([
      expect.objectContaining({
        id: 'call_agent_1',
        runId: 'call_agent_1',
        label: 'Audit the parser',
        state: 'working',
        background: true
      })
    ])
    expect(h.work.hasOpen(sessionId)).toBe(true)
    // The session's agent made this row; attributed to the subagent it would leave the roster.
    const listed = foldStructuredAgentSubagentRoster(
      NO_STRUCTURED_AGENT_SUBAGENT_ROSTER,
      await h.rig.rows()
    )
    expect([...listed.keys()]).toEqual(['call_agent_1'])

    await feed(h.connection, h.frames.slice(h.firstRun))
    expect(await h.roster()).toEqual([
      expect.objectContaining({ state: 'completed', tokens: 33800 })
    ])
    expect(h.work.hasOpen(sessionId)).toBe(false)
  })

  it('leaves a run the child took with it unverifiable', async () => {
    const h = await harness()
    await feed(h.connection, h.frames.slice(0, h.firstRun))
    h.connection.exit()
    await h.adapter.drainObservedExits()
    expect((await h.roster())[0]?.state).toBe('unverifiable')
    expect(h.work.hasOpen(sessionId)).toBe(false)
  })

  it('shows a foreground run in the roster with the tokens its details report', async () => {
    const h = await harness()
    const call = { toolCallId: 'call_fg', toolName: 'Agent', args: { subagent_type: 'Explore' } }
    const result = (status: string, tokens: string) => ({
      content: [],
      details: { description: 'Find callers', status, tokens, activity: 'reading' }
    })
    await feed(h.connection, [
      { type: 'agent_start' },
      { type: 'tool_execution_start', ...call },
      {
        type: 'tool_execution_update',
        ...call,
        partialResult: result('running', '1.2M token')
      }
    ])
    expect((await h.roster())[0]).toMatchObject({
      label: 'Find callers',
      state: 'working',
      tokens: 1_200_000
    })
    await feed(h.connection, [
      { type: 'tool_execution_end', ...call, result: result('error', ''), isError: false }
    ])
    expect((await h.roster())[0]?.state).toBe('failed')
    expect(h.onChildWorkEvidence).not.toHaveBeenCalled()
  })

  it('ends a background run whose result the agent read, which cancels its notification', async () => {
    const h = await harness()
    await feed(h.connection, h.frames.slice(0, h.firstRun))
    const read = (text: string) =>
      feed(h.connection, [
        {
          type: 'tool_execution_end',
          toolCallId: 'call_read',
          toolName: 'get_subagent_result',
          result: { content: [{ type: 'text', text }] }
        }
      ])
    const header = (status: string) =>
      `Agent: agent-1a2b\nType: Agent | Status: ${status} | Tool uses: 3 | Duration: 4s\n\n`
    await read(`${header('running')}Agent is still running.`)
    await read(`${header('stopped')}Agent was stopped and is still winding down.`)
    expect((await h.roster())[0]?.state).toBe('working')
    expect(h.work.hasOpen(sessionId)).toBe(true)

    await read(`${header('stopped')}No output.`)
    expect((await h.roster())[0]?.state).toBe('stopped')
    expect(h.work.hasOpen(sessionId)).toBe(false)
  })
})
