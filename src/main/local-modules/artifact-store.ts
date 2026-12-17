import {
  LocalModuleRevisionSchema,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry,
  type LocalModuleSnapshot
} from '../../shared/local-modules/artifacts'
import { createArtifactContent, type Artifact } from './artifact-content'

type Revision = {
  revision: number
  artifacts: ReadonlySet<Artifact>
  references: number
}

type WindowLease = { active?: Revision; pending: Revision[] }

type PublishedArtifact = { artifact: Artifact; windows: ReadonlyMap<number, WindowLease> }
const published = new Map<string, PublishedArtifact>()

export type LocalModuleArtifactStore = {
  publish(
    revision: number,
    modules: LocalModuleBuild['modules'],
    owners: ReadonlyMap<string, string>,
    chatOverride: boolean,
    windows: number[]
  ): LocalModuleSnapshot
  retain(windowId: number, revision: number): void
  acknowledge(windowId: number, revision: number, failed?: boolean, installed?: boolean): void
  disconnect(windowId: number): void
  dispose(): void
}

export function localModuleArtifactResponse(
  url: string,
  head: boolean,
  headers: Headers,
  eligibleWindow: (id: number) => boolean
): Response | undefined {
  const entry = published.get(url)
  if (!entry) {
    return
  }
  const { artifact, windows } = entry
  for (const [id, lease] of windows) {
    if (
      (lease.active?.artifacts.has(artifact) ||
        lease.pending.some((r) => r.artifacts.has(artifact))) &&
      eligibleWindow(id)
    ) {
      headers.set('Content-Type', artifact.mimeType)
      headers.set('Content-Length', String(artifact.bytes.byteLength))
      if (artifact.mimeType === 'image/svg+xml') {
        headers.set('Content-Security-Policy', "sandbox; default-src 'none'")
      }
      return new Response(head ? null : artifact.bytes, { headers })
    }
  }
  return undefined
}

export function createArtifactStore(
  readInstalledArtifact?: (id: string) => LocalModuleCompiledEntry | undefined,
  readStylesMetadata?: () => unknown
): LocalModuleArtifactStore {
  const pool = new Map<string, Artifact>()
  const content = createArtifactContent(pool, readInstalledArtifact, readStylesMetadata)
  const windows = new Map<number, WindowLease>()
  let current: Revision | undefined = { revision: 0, artifacts: new Set(), references: 1 }

  function release(revision: Revision | undefined): void {
    if (!revision || --revision.references !== 0) {
      return
    }
    for (const artifact of revision.artifacts) {
      if (--artifact.references === 0) {
        published.delete(artifact.url)
        pool.delete(artifact.key)
      }
    }
  }

  function retain(windowId: number, revision: number): void {
    if (current?.revision !== revision) {
      return
    }
    let lease = windows.get(windowId)
    if (!lease) {
      lease = { pending: [] }
      windows.set(windowId, lease)
    }
    if (lease.active === current || lease.pending.includes(current)) {
      return
    }
    current.references++
    // A frozen window pins its actual graph and at most one superseded delivery.
    if (lease.pending.length === 2) {
      release(lease.pending.shift())
    }
    lease.pending.push(current)
  }

  function acknowledge(
    windowId: number,
    revision: number,
    failed = false,
    installed = false
  ): void {
    const lease = windows.get(windowId)
    if (!lease) {
      return
    }
    const accepted = lease.pending.find((offer) => offer.revision === revision)
    if (!accepted && !(installed && lease.active?.revision === revision)) {
      return
    }
    if (failed && !installed) {
      lease.pending = lease.pending.filter((offer) => offer !== accepted)
      release(accepted)
      return
    }
    release(lease.active)
    lease.active = installed ? undefined : accepted
    lease.pending = lease.pending.filter((offer) => {
      if (offer.revision > revision) {
        return true
      }
      if (offer !== lease.active) {
        release(offer)
      }
      return false
    })
  }

  function disconnect(windowId: number): void {
    const lease = windows.get(windowId)
    if (lease) {
      windows.delete(windowId)
      release(lease.active)
      for (const offer of lease.pending) {
        release(offer)
      }
    }
  }

  function dispose(): void {
    for (const id of windows.keys()) {
      disconnect(id)
    }
    release(current)
    current = undefined
    content.clearInstalledStyles()
  }

  function publish(
    revision: number,
    modules: LocalModuleBuild['modules'],
    owners: ReadonlyMap<string, string>,
    chatOverride: boolean,
    windowIds: number[]
  ): LocalModuleSnapshot {
    LocalModuleRevisionSchema.parse(revision)
    if (current && revision <= current.revision) {
      throw new Error('Local module revisions must increase')
    }
    const { snapshot, artifacts } = content.stage(revision, modules, owners, chatOverride)

    // Only a complete, validated revision enters the serving table.
    const previous = current
    current = { revision, artifacts, references: 1 }
    for (const artifact of artifacts) {
      if (artifact.references++ === 0) {
        pool.set(artifact.key, artifact)
        published.set(artifact.url, { artifact, windows })
      }
    }
    for (const id of windowIds) {
      retain(id, revision)
    }
    release(previous)
    return snapshot
  }

  return { publish, retain, acknowledge, disconnect, dispose }
}
