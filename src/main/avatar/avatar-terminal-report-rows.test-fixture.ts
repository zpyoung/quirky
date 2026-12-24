import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import { normalizeCommandPositionals, parseArgs } from '../../cli/args'
import { CHAT_COMMAND_SPECS } from '../../cli/specs/chat'

/** Persisted Claude review and Codex plan rows captured on December 23, reduced to follow-up facts. */
export const recordedTerminalReportRows: Record<'claude' | 'codex', AgentStatusIpcPayload> = {
  claude: {
    paneKey: 'c1ef7a5d-f525-41be-9e5d-8c1d6cc125fa:dfe7a224-46cc-4257-9311-f3c892303581',
    connectionId: null,
    state: 'done',
    agentType: 'claude',
    prompt: '',
    mainAgent: { state: 'done', stateStartedAt: 1798044831906 },
    stateStartedAt: 1798044831906,
    receivedAt: 1798044922269,
    evidenceObservedAt: 1798044922269
  },
  codex: {
    paneKey: 'fec4e8c2-eb51-42fe-a277-cffe29aa9ae6:223303a2-2528-47ab-95a1-bb19973cf032',
    connectionId: null,
    state: 'done',
    agentType: 'codex',
    prompt:
      'The user asked (relayed by their avatar): "ShopScout: I want one page that sums up my week of watches: what dropped, what alerted, what\'s paused, and what it cost me in searches. Have Codex plan it, P',
    mainAgent: { state: 'done', stateStartedAt: 1798043713308 },
    stateStartedAt: 1798043713309,
    receivedAt: 1798043713309,
    evidenceObservedAt: 1798043713309,
    turnStartedAt: 1798043651785,
    turnEndedAt: 1798043713309,
    turnEndDisposition: 'identified',
    lastAssistantMessage:
      'Plan ready for Pi-Bolt at [docs/quirk/plans/2026-12-23-watch-week.md](docs/quirk/plans/2026-12-23-watch-week.md).\n\nIt covers one page and one PR, defines the UTC week, maps all four sections to their data sources, and specifies acceptance tests.\n\nIt also flags missing alert history and weekly search accounting, with a plan to track searches going forward without inventing historical totals.\n\nVerified against latest `origin/main`, including PR #37. No implementation, commit, push, or PR created.'
  }
}

export const recordedTerminalReportCases = [
  { agent: 'claude', delivery: 'launch', recorded: recordedTerminalReportRows.claude },
  { agent: 'codex', delivery: 'launch', recorded: recordedTerminalReportRows.codex },
  { agent: 'claude', delivery: 'message', recorded: recordedTerminalReportRows.claude },
  { agent: 'codex', delivery: 'message', recorded: recordedTerminalReportRows.codex }
] as const

/** Parses the emitted finish command with the shipping CLI argument rules. */
export function terminalReportCommandParams(prompt: string, result: string) {
  const command = /Run: quirky chat ping (\S+) --text "([^"]+)"/.exec(prompt)
  if (command === null) {
    throw new Error('the message must include the executable finish command')
  }
  const parsed = normalizeCommandPositionals(
    CHAT_COMMAND_SPECS,
    parseArgs(['chat', 'ping', command[1], '--text', command[2].replace('YOUR RESULT', result)])
  )
  return { to: parsed.flags.get('to'), text: parsed.flags.get('text') }
}
