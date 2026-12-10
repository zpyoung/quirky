import type { RpcClient } from '../transport/rpc-client'
import { reportWorkerTakeoverOncePerWindow } from '../../../src/shared/worker-terminal-takeover-report-gate'
import { workerTerminalTakeoverReport } from './mobile-terminal-operations'

type ReportClient = RpcClient
let reportsByClient = new WeakMap<ReportClient, Map<string, number>>()

// The same logical client owns relay/direct cutover; never reroute a report via active UI state.
export function reportWorkerTerminalUserInput(client: ReportClient, terminal: string): void {
  let reports = reportsByClient.get(client)
  if (!reports) {
    reports = new Map()
    reportsByClient.set(client, reports)
  }
  reportWorkerTakeoverOncePerWindow(reports, terminal, async () => {
    const reply = await workerTerminalTakeoverReport.request(
      client,
      { terminal },
      { timeoutMs: 5_000, budgetSpansConnect: true, failWhenDisconnected: true }
    )
    if (!workerTerminalTakeoverReport.interpret(reply).accepted) {
      throw new Error('Worker takeover report rejected')
    }
  })
}

export function resetWorkerTerminalTakeoverReportsForTest(): void {
  reportsByClient = new WeakMap()
}
