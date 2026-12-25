import {
  fileReferenceInspectParams,
  fileReferenceInspectResult,
  fileReferenceOpenParams,
  fileReferenceOpenResult,
  fileReferencePickParams,
  fileReferencePickResult
} from './file-references'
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
import { hostMethod } from './host-method-definition'

/** Reads and references to the files of a project. */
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
  )
]
