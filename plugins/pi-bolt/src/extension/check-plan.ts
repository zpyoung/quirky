import { defineHarnessModule } from '@quirky/plugin-sdk/harness-bridge'

// Reading the workspace again can take a while in a large repository.
const CHECKLIST_TIMEOUT_MS = 25_000
const LINKED_LIMIT = 16
const WRITES_A_FILE = new Set(['edit', 'write'])
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__)\/|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$/

/** The test file a tool call writes; null for any other call. */
function writtenTest(toolName: string, args: unknown): string | null {
  if (!WRITES_A_FILE.has(toolName) || typeof args !== 'object' || args === null) {
    return null
  }
  const path = 'path' in args ? args.path : null
  return typeof path === 'string' && path.length <= 1024 && TEST_FILE.test(path) ? path : null
}

/** Shows how many checks are open, and names the tests this run wrote. Quirky picks the checks. */
export const checkPlan = defineHarnessModule({
  id: 'check-plan',
  start(bridge) {
    const linked = new Set<string>()
    const show = async () => {
      const { checklist } = await bridge.request(
        'checklist',
        {},
        { timeoutMs: CHECKLIST_TIMEOUT_MS }
      )
      const total = checklist ? checklist.items.length + checklist.omitted : 0
      bridge.showStatus(
        checklist && total > 0
          ? `Checks: ${total - checklist.openCount} of ${total} passed · ${checklist.revision.slice(-8)}`
          : null
      )
    }
    // What the last run left on screen is about files this run may change.
    bridge.on('agent_start', () => bridge.showStatus(null))
    bridge.on('tool_execution_start', ({ toolName, args }) => {
      const path = writtenTest(toolName, args)
      if (path && linked.size < LINKED_LIMIT) {
        linked.add(path)
      }
    })
    bridge.on('agent_settled', () => {
      if (linked.size > 0) {
        bridge.report('tests-linked', { paths: [...linked] })
        linked.clear()
      }
      return show()
    })
    bridge.onTurnedOff(() => linked.clear())
    bridge.onConnected(show)
  }
})
