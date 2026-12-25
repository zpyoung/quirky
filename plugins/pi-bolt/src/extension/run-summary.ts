import { defineHarnessModule, type RunTotals } from '@quirky/plugin-sdk/harness-bridge'

function totalsLine({ runs, toolCalls, toolFailures }: RunTotals): string {
  const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
  return [
    counted(runs, 'run'),
    counted(toolCalls, 'tool call'),
    ...(toolFailures > 0 ? [`${toolFailures} failed`] : [])
  ].join(' · ')
}

/** Counts each run's tool calls. Quirky keeps the counts, so they outlast this process. */
export const runSummary = defineHarnessModule({
  id: 'run-summary',
  start(bridge) {
    let run: { startedAt: number; toolCalls: number; toolFailures: number } | null = null
    // An automatic retry starts the agent again inside the same run.
    bridge.on('agent_start', () => {
      run ??= { startedAt: Date.now(), toolCalls: 0, toolFailures: 0 }
    })
    bridge.on('tool_execution_end', ({ isError }) => {
      if (run) {
        run.toolCalls += 1
        run.toolFailures += isError ? 1 : 0
      }
    })
    bridge.on('agent_settled', () => {
      if (run) {
        const { startedAt, ...counts } = run
        run = null
        bridge.report('run-finished', { ...counts, durationMs: Date.now() - startedAt })
      }
    })
    // A run it hears only part of isn't counted.
    bridge.onTurnedOff(() => {
      run = null
    })
    bridge.onCommand('show-totals', (totals) => {
      bridge.showStatus(totalsLine(totals))
      return { shown: true }
    })
    bridge.onConnected(async () => {
      const totals = await bridge.request('totals', {})
      if (totals.runs > 0) {
        bridge.showStatus(totalsLine(totals))
      }
    })
  }
})
