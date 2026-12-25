export type FileItem = 'file' | 'folder'

export type FileReferencePlace =
  /** The same path in whichever checkout of the project has it. */
  | { kind: 'project'; path: string }
  /** One exact worktree or folder. */
  | { kind: 'workspace'; workspaceId: string; path: string }
  /** An item outside the project that the owner chose. Only this host can read the handle. */
  | { kind: 'external'; handle: string }

export type FileReference = {
  place: FileReferencePlace
  /** What it was when it was saved. */
  item?: FileItem
  /** Whole lines. Leave the digest out to learn the one they have now. */
  lines?: { start: number; end: number; digest?: string }
  /** The `seen` of an earlier answer, to learn whether it is still the same item. */
  known?: string
}

export type FileReferenceSighting = {
  /** Store this and pass it back as `known`. Only this host can read it. */
  seen?: string
  /** A digest of a whole file. Absent for a folder, for a file over 1 MiB and for one that may hold secrets. */
  revision?: string
  lines?: { start: number; end: number; digest: string }
}

export type FileReferenceInspection = FileReferenceSighting & {
  state: 'available' | 'changed' | 'missing' | 'ambiguous' | 'offline' | 'unsupported'
  reason?:
    | 'lines'
    | 'edited'
    | 'branch'
    | 'rewritten'
    | 'replaced'
    | 'outside'
    | 'workspace'
    | 'remote'
    | 'too_large'
    | 'secret'
  item?: FileItem
  /** The checkouts that have it. */
  workspaces?: { workspaceId: string; name: string }[]
  /** Where the very item that `known` describes went, inside the same workspace. */
  moved?: FileReferenceSighting & {
    workspaceId: string
    path: string
    state: 'available' | 'changed'
    reason?: 'lines' | 'edited'
  }
}

export type FileReferencePickResult =
  | {
      status: 'picked'
      item: FileItem
      /** The workspace, or the item outside the project. Never where it is. */
      name: string
      place: Exclude<FileReferencePlace, { kind: 'project' }>
    }
  | { status: 'choosing' | 'cancelled' | 'busy' | 'unavailable' | 'unsupported' }

export type SourceRevision = { tree: 'working' } | { tree: 'commit'; commit: string }

/** Some whole lines of one file at one revision. */
export type CitedLines = {
  workspaceId: string
  path: string
  /** SHA-256 of the file they were read from, such as a source snapshot gives. */
  contentDigest: string
  lines: { start: number; end: number }
  revision: SourceRevision
  /** Shows them on one side of a diff. `other` is the revision on the other side. */
  diff?: { side: 'original' | 'modified'; other: SourceRevision }
}

export type CitationCheck = {
  state: 'available' | 'changed' | 'missing' | 'offline' | 'unsupported'
  reason?:
    | 'lines'
    | 'replaced'
    | 'outside'
    | 'workspace'
    | 'revision'
    | 'remote'
    | 'too_large'
    | 'secret'
    | 'diff'
}

export type FileReferencesContext = {
  /** Desktop invocations only. Call again with the same ID while the answer is `choosing`. */
  pick(input: {
    projectKey: string
    operationId: string
    item: FileItem
  }): Promise<FileReferencePickResult>
  /** Up to 50 references. The results are in the same order. */
  inspect(input: {
    projectKey: string
    references: FileReference[]
  }): Promise<{ results: FileReferenceInspection[] }>
  /** Desktop invocations only. Checks the reference again before it opens anything. */
  open(input: {
    projectKey: string
    reference: FileReference
  }): Promise<{ opened: boolean; result: FileReferenceInspection }>
  /** Needs `fileReferences.source@1`. Up to 20 citations. The results are in the same order. */
  cite(input: { projectKey: string; citations: CitedLines[] }): Promise<{
    results: (CitationCheck & {
      /** Only for `available` lines. It names nothing, and only this host can read it. */
      reference?: string
    })[]
  }>
  /** Needs `fileReferences.source@1`. Desktop invocations only. Checks everything again first. */
  openCited(input: {
    projectKey: string
    reference: string
  }): Promise<{ opened: boolean; result: CitationCheck }>
}
