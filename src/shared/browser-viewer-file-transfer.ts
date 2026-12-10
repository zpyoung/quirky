import type { StagedRuntimeUploadFileIdentity } from './runtime-upload-staging-contract'

export type BrowserViewerFileChooserRequest = { requestId: string; multiple: boolean }

export type BrowserViewerFile = { filename: string; byteLength: number }

export type BrowserViewerFileUploadRequest = {
  environmentId: string
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId: string
  requestId: string
  fileIndex: number
  sourcePath: string
  expected: StagedRuntimeUploadFileIdentity
}

export const BROWSER_VIEWER_FILE_TRANSFER_TIMEOUT_MS = 120_000
