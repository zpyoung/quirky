import React from 'react'
import { translate } from '@/i18n/i18n'
import { RailPageBand } from '@/components/rail-page/RailPage'
import { useRailPageMode } from '@/components/rail-page/rail-page-mode'
import { AutomationsPageBreadcrumb } from './AutomationsPageBreadcrumb'

export function AutomationsPageTopBar({
  pageView,
  isDetailOpen,
  selectedAutomationName,
  runPageOrigin,
  showAutomationsList,
  showRunsDashboard,
  showAutomationDetails
}: {
  pageView: 'automations' | 'runs' | 'run'
  isDetailOpen: boolean
  selectedAutomationName?: string
  runPageOrigin: 'automation' | 'runs'
  showAutomationsList: () => void
  showRunsDashboard: () => void
  showAutomationDetails: () => void
}): React.JSX.Element {
  const railPage = useRailPageMode()
  const Header = railPage ? RailPageBand : 'header'
  return (
    <Header
      className={railPage ? undefined : 'flex shrink-0 items-center px-3 pb-3 md:px-5'}
      style={
        railPage ? undefined : { paddingRight: 'max(0.75rem, var(--window-controls-width, 0px))' }
      }
    >
      {pageView === 'runs' || pageView === 'run' ? (
        <AutomationsPageBreadcrumb
          current={pageView}
          onBackToAutomations={showAutomationsList}
          onBackToRuns={showRunsDashboard}
          automationName={runPageOrigin === 'automation' ? selectedAutomationName : undefined}
          onBackToAutomation={showAutomationDetails}
        />
      ) : isDetailOpen && selectedAutomationName ? (
        <AutomationsPageBreadcrumb
          current="automation"
          automationName={selectedAutomationName}
          onBackToAutomations={showAutomationsList}
        />
      ) : (
        <h1 className="truncate text-base font-semibold leading-8">
          {translate('auto.components.automations.AutomationsPage.77c2778945', 'Automations')}
        </h1>
      )}
    </Header>
  )
}
