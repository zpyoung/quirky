import {
  approvedRequirementsListParams,
  approvedRequirementsListResult,
  approvedRequirementsReadParams,
  approvedRequirementsReadResult
} from './approved-requirements'
import {
  workEvidenceListParams,
  workEvidenceListResult,
  workEvidenceReadParams,
  workEvidenceReadResult
} from './work-evidence'
import {
  captureConfirmParams,
  captureConfirmResult,
  captureOpenParams,
  captureOpenResult,
  captureReadParams,
  captureReadResult
} from './capture-draft'
import {
  fileReferenceInspectParams,
  fileReferenceInspectResult,
  fileReferenceOpenParams,
  fileReferenceOpenResult,
  fileReferencePickParams,
  fileReferencePickResult
} from './file-references'
import {
  languageNavigationCancelParams,
  languageNavigationCancelResult,
  languageNavigationCloseParams,
  languageNavigationCloseResult,
  languageNavigationOpenParams,
  languageNavigationOpenResult,
  languageNavigationQueryParams,
  languageNavigationQueryResult,
  languageNavigationUpdateParams,
  languageNavigationUpdateResult
} from './language-navigation'
import {
  projectActivityDecisionsResult,
  projectActivityOpenParams,
  projectActivityOpenResult,
  projectActivityReadParams,
  projectActivitySessionsResult
} from './project-activity'
import { requirementVerdictsParams, requirementVerdictsResult } from './requirement-verdicts'
import {
  sourceCiteParams,
  sourceCiteResult,
  sourceOpenCitedParams,
  sourceOpenCitedResult
} from './source-citations'
import {
  sourceSnapshotCloseParams,
  sourceSnapshotCloseResult,
  sourceSnapshotListParams,
  sourceSnapshotListResult,
  sourceSnapshotOpenParams,
  sourceSnapshotOpenResult,
  sourceSnapshotReadParams,
  sourceSnapshotReadResult
} from './source-snapshots'
import {
  reviewNoteAddParams,
  reviewNoteAddResult,
  reviewNoteStatusParams,
  reviewNoteStatusResult
} from './review-notes'
import {
  workspaceTabsFindParams,
  workspaceTabsFindResult,
  workspaceTabsOpenParams,
  workspaceTabsOpenResult,
  workspaceTabsStartTerminalParams,
  workspaceTabsStartTerminalResult
} from './workspace-tabs'
import { hostMethod } from './host-method-definition'

/**
 * Reads of a project's source and what happens in it, references to what is in it, notes on it and
 * tabs that show it. None runs a command or edits a file.
 */
export const workspaceSourceMethods = [
  hostMethod(
    'sourceSnapshots.open',
    'sourceSnapshots:read',
    false,
    sourceSnapshotOpenParams,
    sourceSnapshotOpenResult
  ),
  hostMethod(
    'sourceSnapshots.list',
    'sourceSnapshots:read',
    false,
    sourceSnapshotListParams,
    sourceSnapshotListResult
  ),
  hostMethod(
    'sourceSnapshots.read',
    'sourceSnapshots:read',
    false,
    sourceSnapshotReadParams,
    sourceSnapshotReadResult
  ),
  hostMethod(
    'sourceSnapshots.close',
    'sourceSnapshots:read',
    false,
    sourceSnapshotCloseParams,
    sourceSnapshotCloseResult
  ),
  hostMethod(
    'languageNavigation.open',
    'languageNavigation:read',
    false,
    languageNavigationOpenParams,
    languageNavigationOpenResult
  ),
  hostMethod(
    'languageNavigation.query',
    'languageNavigation:read',
    false,
    languageNavigationQueryParams,
    languageNavigationQueryResult
  ),
  hostMethod(
    'languageNavigation.update',
    'languageNavigation:read',
    false,
    languageNavigationUpdateParams,
    languageNavigationUpdateResult
  ),
  hostMethod(
    'languageNavigation.cancel',
    'languageNavigation:read',
    false,
    languageNavigationCancelParams,
    languageNavigationCancelResult
  ),
  hostMethod(
    'languageNavigation.close',
    'languageNavigation:read',
    false,
    languageNavigationCloseParams,
    languageNavigationCloseResult
  ),
  hostMethod(
    'fileReferences.pick',
    'fileReferences:use',
    false,
    fileReferencePickParams,
    fileReferencePickResult
  ),
  hostMethod(
    'fileReferences.inspect',
    'fileReferences:use',
    false,
    fileReferenceInspectParams,
    fileReferenceInspectResult
  ),
  hostMethod(
    'fileReferences.open',
    'fileReferences:use',
    false,
    fileReferenceOpenParams,
    fileReferenceOpenResult
  ),
  hostMethod('captures.read', 'captures:review', false, captureReadParams, captureReadResult),
  hostMethod(
    'captures.confirm',
    'captures:review',
    false,
    captureConfirmParams,
    captureConfirmResult
  ),
  hostMethod('captures.open', 'captures:review', false, captureOpenParams, captureOpenResult),
  hostMethod(
    'projectActivity.sessions',
    'projectActivity:read',
    false,
    projectActivityReadParams,
    projectActivitySessionsResult
  ),
  hostMethod(
    'projectActivity.decisions',
    'projectActivity:read',
    false,
    projectActivityReadParams,
    projectActivityDecisionsResult
  ),
  hostMethod(
    'projectActivity.open',
    'projectActivity:read',
    false,
    projectActivityOpenParams,
    projectActivityOpenResult
  ),
  hostMethod(
    'fileReferences.cite',
    'fileReferences:use',
    false,
    sourceCiteParams,
    sourceCiteResult
  ),
  hostMethod(
    'fileReferences.openCited',
    'fileReferences:use',
    false,
    sourceOpenCitedParams,
    sourceOpenCitedResult
  ),
  hostMethod('reviewNotes.add', 'reviewNotes:add', true, reviewNoteAddParams, reviewNoteAddResult),
  hostMethod(
    'reviewNotes.status',
    'reviewNotes:add',
    false,
    reviewNoteStatusParams,
    reviewNoteStatusResult
  ),
  hostMethod(
    'approvedRequirements.list',
    'approvedRequirements:read',
    false,
    approvedRequirementsListParams,
    approvedRequirementsListResult
  ),
  hostMethod(
    'approvedRequirements.read',
    'approvedRequirements:read',
    false,
    approvedRequirementsReadParams,
    approvedRequirementsReadResult
  ),
  hostMethod(
    'approvedRequirements.verdicts',
    'approvedRequirements:read',
    false,
    requirementVerdictsParams,
    requirementVerdictsResult
  ),
  hostMethod(
    'workEvidence.list',
    'workEvidence:read',
    false,
    workEvidenceListParams,
    workEvidenceListResult
  ),
  hostMethod(
    'workEvidence.read',
    'workEvidence:read',
    false,
    workEvidenceReadParams,
    workEvidenceReadResult
  ),
  hostMethod(
    'workspaceTabs.find',
    'workspaceTabs:open',
    false,
    workspaceTabsFindParams,
    workspaceTabsFindResult
  ),
  hostMethod(
    'workspaceTabs.open',
    'workspaceTabs:open',
    true,
    workspaceTabsOpenParams,
    workspaceTabsOpenResult
  ),
  hostMethod(
    'workspaceTabs.startTerminal',
    'workspaceTabs:open',
    true,
    workspaceTabsStartTerminalParams,
    workspaceTabsStartTerminalResult
  )
]
