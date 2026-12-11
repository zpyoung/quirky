import type { ProfileStateDomainReplacement } from '../loading-store/profile-state-authority'
import { ProfileStateWriterConnection } from './profile-state-writer-connection'
import {
  prepareProfileStateSessionDelta,
  type ProfileStateSessionBaseline,
  type ProfileStateSessionDelta
} from './profile-state-session-delta'
export { resolveProfileStateWriterWorkerPath } from './profile-state-writer-worker-path'
export {
  ProfileStateWriterError,
  profileStateWriterFailureOutcome
} from './profile-state-writer-errors'
export type { ProfileStateWriterInitialization } from './profile-state-writer-protocol'

export class ProfileStateWriteWorkerClient extends ProfileStateWriterConnection {
  private readonly sessionBaselines = new Map<string, ProfileStateSessionBaseline>()
  private baselineRevision: number | undefined

  assertWritable(): void {
    this.assertDispatchable()
  }

  writeSerializedState(payload: Buffer): Promise<number> {
    this.sessionBaselines.clear()
    return this.dispatch({ command: 'write-state', payload }).then((response) => response.revision)
  }

  writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[]
  ): Promise<number> {
    this.sessionBaselines.clear()
    return this.dispatch({ command: 'write-complete', replacements }).then(
      (response) => response.revision
    )
  }

  async writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[]
  ): Promise<number> {
    this.assertDispatchable()
    if (this.baselineRevision !== this.lastAcknowledgedRevision) {
      this.sessionBaselines.clear()
    }
    let full: ProfileStateDomainReplacement[] | undefined
    let deltas: ProfileStateSessionDelta[] | undefined
    let baselines: Map<string, ProfileStateSessionBaseline | undefined> | undefined
    for (const [index, replacement] of replacements.entries()) {
      const { domain, payload } = replacement
      const previous = this.sessionBaselines.get(domain)
      const prepared = prepareProfileStateSessionDelta(domain, payload, previous)
      if (previous || prepared) {
        baselines ??= new Map()
        baselines.set(domain, prepared?.baseline)
      }
      if (prepared?.delta) {
        full ??= replacements.slice(0, index)
        deltas ??= []
        deltas.push(prepared.delta)
      } else {
        full?.push(replacement)
      }
    }
    try {
      const response = await this.dispatch({
        command: 'write-domains',
        replacements: full ?? replacements,
        ...(deltas ? { deltas } : {})
      })
      // The submitted bytes are already in storage form. Never infer this baseline from renderer state.
      for (const [domain, baseline] of baselines ?? []) {
        if (baseline) {
          this.sessionBaselines.set(domain, baseline)
        } else {
          this.sessionBaselines.delete(domain)
        }
      }
      this.baselineRevision = response.revision
      return response.revision
    } catch (error) {
      this.sessionBaselines.clear()
      throw error
    }
  }

  writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly unknown[]
  ): Promise<number> {
    try {
      this.assertDispatchable()
      this.sessionBaselines.clear()
      const runPayloads = runs.map((run) => {
        const payload = JSON.stringify(run)
        if (payload === undefined) {
          throw new Error('Automation run is not serializable')
        }
        return payload
      })
      return this.dispatch({ command: 'write-automation', replacements, runPayloads }).then(
        (response) => response.revision
      )
    } catch (error) {
      return Promise.reject(error)
    }
  }

  assertCurrentRevision(): Promise<number> {
    return this.dispatch({ command: 'assert-revision' }).then((response) => response.revision)
  }

  writeJsonExport(targetPath: string): Promise<number> {
    return this.dispatch({ command: 'export-json', targetPath }).then(
      (response) => response.exportedRevision ?? response.revision
    )
  }

  writeLatestJsonExport(dataFile: string): Promise<number | undefined> {
    return this.dispatch({ command: 'export-latest', targetPath: dataFile }).then(
      (response) => response.exportedRevision ?? undefined
    )
  }
}
