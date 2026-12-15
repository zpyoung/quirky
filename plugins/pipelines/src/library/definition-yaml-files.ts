import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PIPELINE_ID_REGEX } from '../domain/pipeline-schema'
import { sha256Hex } from '../store/pipelines-db'

export function projectYamlDir(profileDir: string, projectKey: string): string {
  return join(profileDir, 'pipelines', sha256Hex(projectKey).slice(0, 24))
}

export function definitionYamlPath(profileDir: string, projectKey: string, id: string): string {
  if (!PIPELINE_ID_REGEX.test(id)) {
    throw new Error(`invalid_id:${id}`)
  }
  return join(projectYamlDir(profileDir, projectKey), `${id}.yaml`)
}

export function readDefinitionYamlFile(
  profileDir: string,
  projectKey: string,
  id: string
): string | null {
  try {
    return readFileSync(definitionYamlPath(profileDir, projectKey, id), 'utf8')
  } catch {
    return null
  }
}

export function writeDefinitionYamlAtomic(
  profileDir: string,
  projectKey: string,
  id: string,
  rawYaml: string,
  nowMs: number
): void {
  const dir = projectYamlDir(profileDir, projectKey)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const dest = definitionYamlPath(profileDir, projectKey, id)
  const tmp = `${dest}.tmp-${process.pid}-${nowMs}`
  writeFileSync(tmp, rawYaml, { encoding: 'utf8', mode: 0o600 })
  try {
    renameSync(tmp, dest)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error
  }
}
