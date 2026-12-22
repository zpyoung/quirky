import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { DeviceEntry } from './device-entry'
import { parseDeviceRegistryRows } from './device-registry-file-read'

const MAX_READS = 5

/**
 * The registry file a save is about to replace, held open across the rename. A writer that edits
 * the file in place just before the rename writes into this copy, where the path no longer shows it.
 */
export class ReplacedDeviceRegistryFile {
  private constructor(private readonly fd: number) {}

  /** Null when there is no readable file to replace. */
  static open(registryPath: string): ReplacedDeviceRegistryFile | null {
    try {
      return new ReplacedDeviceRegistryFile(openSync(registryPath, 'r'))
    } catch {
      return null
    }
  }

  /** The rows of an edit made since `snapshot` was read, or null. `wait` runs while one is half-written. */
  editedSince(snapshot: string | null, wait: () => void): DeviceEntry[] | null {
    for (let attempt = 1; attempt <= MAX_READS; attempt++) {
      const raw = this.readText()
      if (raw === null || raw === snapshot) {
        return null
      }
      try {
        return parseDeviceRegistryRows(raw)
      } catch {
        wait()
      }
    }
    return null
  }

  close(): void {
    closeSync(this.fd)
  }

  /** Null when the file can't be read. */
  readText(): string | null {
    try {
      const bytes = Buffer.alloc(fstatSync(this.fd).size)
      return bytes.toString('utf-8', 0, readSync(this.fd, bytes, 0, bytes.length, 0))
    } catch {
      return null
    }
  }
}
