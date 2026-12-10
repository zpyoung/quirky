import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { PROTOCOL_VERSION } from './daemon-protocol-version'

const GENERATION_RANGE = 2 ** 40
const ENDPOINT_ARTIFACT = /^daemon-v([1-9]\d*)\.(?:pid|token)$/
const activeEndpoints = new Map<string, number>()

// Keep the numeric filename older apps scan for downgrade holds, without changing the wire version.
export function selectDaemonEndpoint(runtimeDir: string, appVersion: string | null): void {
  if (appVersion === null) {
    activeEndpoints.delete(runtimeDir)
    return
  }
  const key = createHash('sha256').update(appVersion).digest().readUIntBE(0, 5)
  activeEndpoints.set(runtimeDir, PROTOCOL_VERSION * GENERATION_RANGE + key)
}

export function activeDaemonEndpoint(runtimeDir: string): number {
  return activeEndpoints.get(runtimeDir) ?? PROTOCOL_VERSION
}

export function preferredDaemonEndpoint(runtimeDir: string, protocol: number): number {
  return protocol === PROTOCOL_VERSION ? activeDaemonEndpoint(runtimeDir) : protocol
}

export function daemonEndpointProtocol(endpoint: number): number {
  return endpoint < GENERATION_RANGE ? endpoint : Math.floor(endpoint / GENERATION_RANGE)
}

export async function listDaemonEndpoints(runtimeDir: string): Promise<number[]> {
  let names: string[]
  try {
    names = await readdir(runtimeDir)
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  const endpoints = new Set<number>()
  for (const name of names) {
    const match = ENDPOINT_ARTIFACT.exec(name)
    if (match) {
      const endpoint = Number(match[1])
      if (Number.isSafeInteger(endpoint)) {
        endpoints.add(endpoint)
      }
    }
  }
  return [...endpoints]
}
