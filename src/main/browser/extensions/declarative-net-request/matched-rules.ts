import type { DnrRequestAction } from './matching/ruleset-matcher'

const MAX_MATCHES = 512
const WINDOW_MS = 10 * 60 * 1000
const MAX_CALLS = 20

type Matched = { rule: { ruleId: number; rulesetId: string }; tabId: number; timeStamp: number }

export class DnrMatchHistory {
  private readonly records: Matched[] = []
  private readonly requests = new WeakMap<DnrRequestAction, number>()
  private readonly calls: number[] = []

  record(action: DnrRequestAction, requestId: number, tabId: number): void {
    if (this.requests.get(action) === requestId) {
      return
    }
    this.requests.set(action, requestId)
    if (this.records.length === MAX_MATCHES) {
      this.records.shift()
    }
    this.records.push({
      rule: { ruleId: action.rule.ruleId, rulesetId: action.rule.rulesetId },
      tabId,
      timeStamp: Date.now()
    })
  }

  read(
    filter: { tabId?: number; minTimeStamp?: number },
    isGuest: (tabId: number) => boolean
  ): { rulesMatchedInfo: Matched[] } | null {
    const now = Date.now()
    const cutoff = now - WINDOW_MS
    while (this.calls[0] !== undefined && this.calls[0] < cutoff) {
      this.calls.shift()
    }
    if (this.calls.length === MAX_CALLS) {
      return null
    }
    this.calls.push(now)
    const rulesMatchedInfo: Matched[] = []
    const earliest = Math.max(filter.minTimeStamp ?? 0, cutoff)
    for (const record of this.records) {
      const tabId = isGuest(record.tabId) ? record.tabId : -1
      if (record.timeStamp >= earliest && (filter.tabId === undefined || filter.tabId === tabId)) {
        rulesMatchedInfo.push(tabId === record.tabId ? record : { ...record, tabId })
      }
    }
    return { rulesMatchedInfo }
  }
}
