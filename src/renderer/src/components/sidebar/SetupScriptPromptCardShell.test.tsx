// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SetupScriptPromptCardShell } from './SetupScriptPromptCardShell'

afterEach(cleanup)

describe('SetupScriptPromptCardShell', () => {
  it.each([
    { repoDisplayName: 'workday-shopscout', setup: null },
    { repoDisplayName: 'workday-digest-service', setup: null },
    { repoDisplayName: 'workday-digest-web', setup: null },
    { repoDisplayName: 'workday-pando', setup: 'pnpm install' }
  ])(
    'reserves bounded sidebar space for $repoDisplayName instead of covering worktrees',
    ({ repoDisplayName, setup }) => {
      const view = render(
        <TooltipProvider>
          <SetupScriptPromptCardShell
            repoBadgeColor=""
            repoDisplayName={repoDisplayName}
            isInspectionError={false}
            sharedSetupIgnored={false}
            isPackageManagerSuggestion={setup !== null}
            candidateSource={setup ? 'package manager (package.json)' : null}
            candidateProvenance={setup ? 'package.json' : null}
            detectedSetupPreview={setup ? { setup, archive: '', editable: true } : null}
            isImporting={false}
            renderedStateOk
            onDismiss={vi.fn()}
            onRetryInspection={vi.fn()}
            onConfigure={vi.fn()}
            onImport={vi.fn()}
            onSetupDraftChange={vi.fn()}
          />
        </TooltipProvider>
      )
      const layer = view.container.querySelector('[data-setup-script-prompt-layer]')
      const surface = layer?.firstElementChild

      expect(layer?.classList.contains('absolute')).toBe(false)
      expect(layer?.classList.contains('shrink-0')).toBe(true)
      expect(layer?.classList.contains('overflow-y-auto')).toBe(false)
      expect(surface?.classList.contains('bg-card')).toBe(true)
      expect(surface?.classList.contains('text-card-foreground')).toBe(true)
      expect(view.getByText('Add a setup script')).toBeTruthy()
      if (setup) {
        expect(view.getByRole('textbox', { name: 'Detected setup script' })).toHaveProperty(
          'value',
          setup
        )
        expect(view.getByRole('button', { name: /^Save$/ })).toBeTruthy()
        expect(view.getByRole('button', { name: 'Configure manually' })).toBeTruthy()
      } else {
        expect(
          view.getByText('Add a setup command to run when Quirky creates new worktrees.')
        ).toBeTruthy()
        expect(view.getByRole('button', { name: /^Configure$/ })).toBeTruthy()
      }
    }
  )
})
