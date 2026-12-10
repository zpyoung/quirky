import type { AutomationService } from '../automations/service'
import { createRuntimeAutomationService } from '../automations/runtime-automation-service'
import { mainProcessState as state } from './main-process-state'
import { isNativeUpdateInstallUnderWay } from '../updater'
import { automationUsageClient } from '../usage/usage-service-protocol'

export function initializeMainProcessAutomations(): AutomationService {
  const store = state.store
  const runtime = state.runtime
  const usage = state.usage
  if (!store || !runtime || !usage) {
    throw new Error('Runtime and usage service must be initialized before automations')
  }
  const service = createRuntimeAutomationService({
    store,
    runtime,
    claudeUsage: automationUsageClient(usage, 'claudeUsage'),
    codexUsage: automationUsageClient(usage, 'codexUsage'),
    // Why: desktop clients mirror remote-host automations, but only a server process should execute remote_host_service-owned schedules.
    headless: state.isServeMode,
    // A macOS update closes windows long before will-quit.
    isHostQuitting: () => state.isQuitting || isNativeUpdateInstallUnderWay()
  })
  state.automations = service
  return service
}
