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
import { hostMethod } from './host-method-definition'

/** Reads of a project's source, references to its files and notes on it. None runs or edits a file. */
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
  )
]
