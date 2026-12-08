import { useEffect, useState } from 'react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { parseHoldKey } from '../../../../shared/avatar/avatar-hold-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { NeedsYouList } from './NeedsYouList'
import { NeedsYouRecent } from './NeedsYouRecent'
import { useNeedsYouView } from './use-needs-you-view'

type PanelTab = 'needs-you' | 'recent'

function firstLocalAskId(waiting: ReturnType<typeof useNeedsYouView>['waiting']): string | null {
  for (const entry of waiting) {
    const key = parseHoldKey(entry.item.holdKey)
    if (entry.host.hostKey === LOCAL_EXECUTION_HOST_ID && key?.kind === 'ask') {
      return key.askId
    }
  }
  return null
}

/**
 * The right-sidebar Needs you tab: everything blocking work and the updates worth a look, with
 * Recent beside it for what ended in the last 7 days.
 */
export default function NeedsYouPanel(): React.JSX.Element {
  const { count, waiting } = useNeedsYouView()
  const [tab, setTab] = useState<PanelTab>('needs-you')
  const setAskPanelShownAskId = useAppStore((state) => state.setAskPanelShownAskId)
  // The ask notification escalation treats an ask as seen only while a panel shows its card.
  const shownAskId = tab === 'needs-you' ? firstLocalAskId(waiting) : null
  useEffect(() => {
    setAskPanelShownAskId(shownAskId)
    return () => setAskPanelShownAskId(null)
  }, [shownAskId, setAskPanelShownAskId])
  return (
    <div data-testid="needs-you-panel" className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center border-b border-border px-3">
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value === 'recent' ? 'recent' : 'needs-you')}
        >
          <TabsList>
            <TabsTrigger value="needs-you">
              {translate('components.needsYou.title', 'Needs you')}
              {count > 0 ? (
                <span
                  data-needs-you-tab-count=""
                  className="text-2xs font-semibold text-agent-question-text"
                >
                  {count}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="recent">
              {translate('components.needsYou.recent.tab', 'Recent')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </header>
      {tab === 'recent' ? (
        <NeedsYouRecent />
      ) : (
        <NeedsYouList onOpenRecent={() => setTab('recent')} />
      )}
    </div>
  )
}
