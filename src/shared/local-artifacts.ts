export const LOCAL_ARTIFACT_CHANNELS = {
  list: 'localArtifacts:list',
  reveal: 'localArtifacts:reveal',
  openFolder: 'localArtifacts:openFolder',
  trash: 'localArtifacts:trash'
} as const

export type LocalArtifactRef = {
  entry: string
  revision: string
}

export type LocalArtifact = LocalArtifactRef & {
  name: string
  type: string
  size: number
  updatedAt: number
  expiresAt: number | null
}

export type LocalArtifactListing =
  | { status: 'ok'; artifacts: LocalArtifact[] }
  | { status: 'permission-denied' }

export type LocalArtifactTrashResult = {
  deleted: number
  failure: 'changed' | 'trash-failed' | null
}

export type LocalArtifactsApi = {
  list: () => Promise<LocalArtifactListing>
  reveal: (artifact: LocalArtifactRef) => Promise<void>
  openFolder: () => Promise<void>
  trash: (artifacts: readonly LocalArtifactRef[]) => Promise<LocalArtifactTrashResult>
}
