import { useState } from 'react'
import { RepoBadgeMark } from '@/components/repo/RepoBadgeLabel'
import {
  ConfigureOnlyAction,
  DetectedSetupPreview,
  DetectedSetupSummary,
  DismissButton,
  InspectionErrorActions,
  PackageManagerActions,
  ReviewSetupAction,
  SetupScriptPromptBody
} from './SetupScriptPromptCardViews'
import { SetupScriptReviewDialog } from './SetupScriptReviewDialog'
import { translate } from '@/i18n/i18n'
import type { DetectedSetupPreviewContent } from '@/lib/setup-script-prompt'

type SetupScriptPromptCardShellProps = {
  repoBadgeColor: string
  repoDisplayName: string
  isInspectionError: boolean
  sharedSetupIgnored: boolean
  isPackageManagerSuggestion: boolean
  candidateSource: string | null
  candidateProvenance: string | null
  detectedSetupPreview: DetectedSetupPreviewContent | null
  unsupportedFields?: readonly string[]
  isImporting: boolean
  renderedStateOk: boolean
  onDismiss: () => void
  onRetryInspection: () => void
  onConfigure: () => void
  onImport: () => void
  onSetupDraftChange: (value: string) => void
}

export function SetupScriptPromptCardShell({
  repoBadgeColor,
  repoDisplayName,
  isInspectionError,
  sharedSetupIgnored,
  isPackageManagerSuggestion,
  candidateSource,
  candidateProvenance,
  detectedSetupPreview,
  unsupportedFields,
  isImporting,
  renderedStateOk,
  onDismiss,
  onRetryInspection,
  onConfigure,
  onImport,
  onSetupDraftChange
}: SetupScriptPromptCardShellProps): React.JSX.Element {
  const [reviewOpen, setReviewOpen] = useState(false)
  const showDetected = !isInspectionError && !sharedSetupIgnored && detectedSetupPreview !== null
  return (
    <div data-setup-script-prompt-layer="" className="shrink-0 px-3 pb-2">
      <div className="rounded-lg border border-border bg-card p-2 text-card-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          <p className="shrink-0 text-xs font-semibold leading-snug">
            {translate(
              'auto.components.sidebar.SetupScriptPromptCard.ff1e819a11',
              'Add a setup script'
            )}
          </p>
          <p className="flex min-w-0 flex-1 items-center gap-1 text-2xs text-muted-foreground">
            <RepoBadgeMark color={repoBadgeColor} />
            <span className="truncate">{repoDisplayName}</span>
          </p>
          <DismissButton onDismiss={onDismiss} />
        </div>

        {showDetected && detectedSetupPreview.editable ? null : (
          <p className="mt-1 truncate text-xs leading-snug text-muted-foreground">
            <SetupScriptPromptBody
              isInspectionError={isInspectionError}
              sharedSetupIgnored={sharedSetupIgnored}
              isPackageManagerSuggestion={isPackageManagerSuggestion}
              candidateSource={candidateSource}
            />
          </p>
        )}

        {showDetected && detectedSetupPreview.editable ? (
          <DetectedSetupPreview
            setup={detectedSetupPreview.setup}
            onSetupChange={onSetupDraftChange}
            provenance={candidateProvenance}
          />
        ) : showDetected ? (
          <DetectedSetupSummary
            setup={detectedSetupPreview.setup}
            provenance={candidateProvenance}
          />
        ) : null}

        {isInspectionError ? (
          <InspectionErrorActions onRetry={onRetryInspection} onConfigure={onConfigure} />
        ) : sharedSetupIgnored ? (
          <ConfigureOnlyAction onConfigure={onConfigure} />
        ) : detectedSetupPreview && isPackageManagerSuggestion ? (
          <PackageManagerActions
            isSaving={isImporting}
            onSave={onImport}
            onConfigure={onConfigure}
          />
        ) : detectedSetupPreview ? (
          <ReviewSetupAction onReview={() => setReviewOpen(true)} />
        ) : renderedStateOk ? (
          <ConfigureOnlyAction onConfigure={onConfigure} />
        ) : null}
      </div>
      {/* Imported scripts are saved verbatim, so saving only happens after the full text is on screen. */}
      {showDetected && !detectedSetupPreview.editable ? (
        <SetupScriptReviewDialog
          open={reviewOpen}
          onOpenChange={setReviewOpen}
          repoDisplayName={repoDisplayName}
          setup={detectedSetupPreview.setup}
          archive={detectedSetupPreview.archive}
          provenance={candidateProvenance}
          unsupportedFields={unsupportedFields}
          isSaving={isImporting}
          onSave={onImport}
        />
      ) : null}
    </div>
  )
}
