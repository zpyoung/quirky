import type { WatchWorktreeResult } from '../../shared/watch-worktree-result'
import type { PathStat } from '../../shared/path-stat'
import type { PathExistenceResult } from '../../shared/path-existence-batch'
import type { RuntimeFileReadChunkResult } from '../../shared/runtime-types'
import type { BrowserViewerFileUploadRequest } from '../../shared/browser-viewer-file-transfer'
import type { SearchOptions, SearchResult } from '../../shared/code-search-types'
import type {
  DirEntry,
  FsChangedPayload,
  FsWatchPausedPayload,
  MarkdownDocument
} from '../../shared/filesystem-entry-types'
import type {
  ImportItemResult,
  ResolveDroppedPathsResult,
  StagedExternalImportSource
} from '../../shared/filesystem-import-result-types'
import type {
  LocalLogTailChangedPayload,
  LocalLogTailReadArgs,
  LocalLogTailReadResult,
  LocalLogTailWatchArgs
} from '../../shared/local-log-tail-types'
import type { SshMutationExpectation } from '../../shared/ssh-types'
import type { LocalFileAccess } from '../../shared/local-file-access'
import type { RemoteFilePreviewAddress } from '../../shared/remote-file-preview-address'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '../../shared/file-write-disk-precondition'
import type {
  CreateVenvResult,
  KernelFrameEvent,
  KernelStartResult,
  PythonEnvironment,
  PythonEnvironments
} from '../../shared/notebook-kernel-types'
import type { RuntimeUploadFileStreamRequest } from '../../shared/runtime-upload-staging-contract'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentProgress,
  AgentSessionAttachmentUploadTarget
} from '../../shared/agent-session-attachments'
import type {
  PrepareDroppedPathsRequest,
  PreparedDroppedPaths
} from '../../shared/native-file-drop-preparation'

export type ExportApi = {
  htmlToPdf: (args: {
    html: string
    title: string
  }) => Promise<
    { success: true; filePath: string } | { success: false; cancelled?: boolean; error?: string }
  >
}

export type FilesystemApi = {
  fs: {
    getPathForFile?: (file: File) => string
    prepareDroppedPaths: (args: PrepareDroppedPathsRequest) => Promise<PreparedDroppedPaths>
    readFileChunk: (args: {
      filePath: string
      connectionId?: string
      access?: LocalFileAccess
      offset: number
      length: number
    }) => Promise<RuntimeFileReadChunkResult>
    readDir: (args: {
      dirPath: string
      connectionId?: string
      followSymlinks?: boolean
    }) => Promise<DirEntry[]>
    readFile: (args: {
      filePath: string
      connectionId?: string
      includeLocalLogMetadata?: boolean
      access?: LocalFileAccess
      /** A viewer that reads images and PDFs by URL; other readers keep their base64. */
      rangePreview?: boolean
    }) => Promise<{
      content: string
      isBinary: boolean
      mediaUrl?: string
      size?: number
      isImage?: boolean
      mimeType?: string
      fileIdentity?: string
    }>
    /** A PDF preview's bytes, for the renderer that minted its quirky-media URL only. */
    readPreviewRange: (args: { url: string; offset: number; length: number }) => Promise<Uint8Array>
    grantRuntimeFilePreview: (args: RemoteFilePreviewAddress) => Promise<{
      content: string
      isBinary: true
      mimeType: string
      mediaUrl: string
      isImage?: true
      size?: number
    } | null>
    readLocalLogTail: (args: LocalLogTailReadArgs) => Promise<LocalLogTailReadResult>
    startLocalLogTail: (args: LocalLogTailWatchArgs) => Promise<void>
    stopLocalLogTail: (args: { subscriptionId: string }) => Promise<void>
    onLocalLogTailChanged: (callback: (payload: LocalLogTailChangedPayload) => void) => () => void
    downloadFile: (args: {
      filePath: string
      connectionId: string
    }) => Promise<{ canceled: true } | { canceled: false; destinationPath: string }>
    downloadFolder: (args: {
      dirPath: string
      connectionId: string
    }) => Promise<{ canceled: true } | { canceled: false; destinationPath: string }>
    saveDownloadedFile: (args: {
      suggestedName: string
      content: string
      encoding: 'utf8' | 'base64'
    }) => Promise<{ canceled: true } | { canceled: false; destinationPath: string }>
    startDownloadedFile: (args: {
      suggestedName: string
    }) => Promise<
      { canceled: true } | { canceled: false; transferId: string; destinationPath: string }
    >
    appendDownloadedFileChunk: (args: {
      transferId: string
      contentBase64: string
    }) => Promise<{ ok: true }>
    finishDownloadedFile: (args: {
      transferId: string
    }) => Promise<{ canceled: false; destinationPath: string }>
    cancelDownloadedFile: (args: { transferId: string }) => Promise<{ ok: true }>
    listMarkdownDocuments: (args: {
      rootPath: string
      connectionId?: string
    }) => Promise<MarkdownDocument[]>
    writeFile: (
      args: {
        filePath: string
        content: string
        connectionId?: string
        access?: LocalFileAccess
        diskPrecondition?: FileWriteDiskPrecondition
      } & SshMutationExpectation
    ) => Promise<FileWriteResult>
    createFile: (
      args: {
        filePath: string
        connectionId?: string
      } & SshMutationExpectation
    ) => Promise<void>
    createDir: (
      args: {
        dirPath: string
        connectionId?: string
        followSymlinks?: boolean
      } & SshMutationExpectation
    ) => Promise<void>
    rename: (
      args: {
        oldPath: string
        newPath: string
        connectionId?: string
        access?: LocalFileAccess
      } & SshMutationExpectation
    ) => Promise<void>
    copy: (
      args: {
        sourcePath: string
        destinationPath: string
        connectionId?: string
      } & SshMutationExpectation
    ) => Promise<void>
    deletePath: (
      args: {
        targetPath: string
        connectionId?: string
        recursive?: boolean
        permanent?: boolean
      } & SshMutationExpectation
    ) => Promise<void>
    stat: (args: {
      filePath: string
      connectionId?: string
      access?: LocalFileAccess
    }) => Promise<PathStat>
    /** Local only: the first or deepest symlink below `rootPath` on the way to `path`, or null (the root watch can't see past one). */
    findSymlinkBelowRoot: (args: {
      rootPath: string
      path: string
      which: 'first' | 'deepest'
    }) => Promise<string | null>
    pathsExist?: (args: {
      filePaths: string[]
      connectionId?: string
    }) => Promise<PathExistenceResult[]>
    pathExists: (args: {
      filePath: string
      connectionId?: string
      access?: LocalFileAccess
    }) => Promise<boolean>
    listFiles: (args: {
      rootPath: string
      connectionId?: string
      excludePaths?: string[]
      requestToken?: string
      maxResults?: number
      searchQuery?: string
      candidatePaths?: string[]
      includeIgnored?: boolean
      allowLegacyIncludeIgnored?: boolean
      followSymlinks?: boolean
      nameFilter?: string
    }) => Promise<string[]>
    cancelListFiles: (args: { requestToken: string }) => Promise<void>
    cancelSearch: (args: { requestToken: string }) => Promise<void>
    search: (
      args: SearchOptions & { connectionId?: string; requestToken?: string }
    ) => Promise<SearchResult>
    importExternalPaths: (
      args: {
        sourcePaths: string[]
        destDir: string
        connectionId?: string
        ensureDir?: boolean
        access?: LocalFileAccess
      } & SshMutationExpectation
    ) => Promise<{ results: ImportItemResult[] }>
    stageExternalPathsForRuntimeUpload: (args: {
      sourcePaths: string[]
      nameExtensionlessImages?: boolean
      filesOnly?: boolean
    }) => Promise<{ sources: StagedExternalImportSource[] }>
    uploadExternalFileToRuntime: (
      args: RuntimeUploadFileStreamRequest
    ) => Promise<{ byteLength: number }>
    uploadBrowserViewerFile?: (args: BrowserViewerFileUploadRequest) => Promise<void>
    resolveDroppedPathsForAgent: (
      args: {
        paths: string[]
        worktreePath: string
        connectionId?: string
      } & SshMutationExpectation
    ) => Promise<ResolveDroppedPathsResult>
    /** Uploads client-local files into a paired server's store for one structured chat. */
    uploadPathsToAgentSessionAttachments: (
      args: AgentSessionAttachmentUploadTarget & { paths: string[]; transferId?: string }
    ) => Promise<AgentSessionAttachmentPathUploadResult>
    onAgentSessionAttachmentProgress?: (
      callback: (progress: AgentSessionAttachmentProgress) => void
    ) => () => void
    /** Local roots resolve with the outcome; remote roots resolve undefined. */
    watchWorktree: (args: {
      worktreePath: string
      connectionId?: string
    }) => Promise<WatchWorktreeResult | undefined>
    /** With `handOver`, a local root resolves with the events queued for this window that it would otherwise miss. */
    unwatchWorktree: (args: {
      worktreePath: string
      connectionId?: string
      handOver?: boolean
    }) => Promise<FsChangedPayload | undefined>
    onFsChanged: (callback: (payload: FsChangedPayload) => void) => () => void
    /** Local watch roots whose auto-reload paused or resumed; main pushes only on change. */
    onWatchPaused: (callback: (payload: FsWatchPausedPayload) => void) => () => void
  }
  notebook: {
    listPythonEnvironments: (args: {
      filePath: string
      rootPath: string | null
      /** False until the notebook is trusted: workspace envs are then listed without running them. */
      runWorkspaceInterpreters: boolean
    }) => Promise<PythonEnvironments>
    describePython: (args: { path: string }) => Promise<PythonEnvironment | null>
    startKernel: (args: { filePath: string; python: string }) => Promise<KernelStartResult>
    installIpykernel: (args: { python: string }) => Promise<{ ok: boolean; detail: string }>
    createVenv: (args: {
      filePath: string
      rootPath: string | null
      python: string
    }) => Promise<CreateVenvResult>
    execute: (args: { filePath: string; code: string }) => Promise<void>
    interrupt: (args: { filePath: string }) => Promise<void>
    shutdownKernel: (args: { filePath: string }) => Promise<void>
    onKernelFrame: (callback: (event: KernelFrameEvent) => void) => () => void
  }
  export: ExportApi
}
