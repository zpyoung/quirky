import { Directory, File, Paths } from 'expo-file-system'
import { requireOptionalNativeModule } from 'expo-modules-core'

const MOBILE_WEB_CACHE_DIRECTORY_NAME = 'mobile-web'

export type GenerationDirectoryEntry = {
  readonly name: string
  readonly isDirectory: boolean
}

/**
 * Everything the generation store does to disk, as plain `file://` uris.
 *
 * The store never imports `expo-file-system`, so its tests run the real write ordering, failure and
 * interruption paths against an in-memory tree instead of a simulator.
 */
export type GenerationFileSystem = {
  readonly rootUri: string
  /** Empty when the directory is missing, so a first run is not a special case. */
  list(uri: string): Promise<readonly GenerationDirectoryEntry[]>
  /** Creates intermediate directories and succeeds when the directory already exists. */
  createDirectory(uri: string): Promise<void>
  /** Both writes create intermediate directories. */
  writeBytes(uri: string, bytes: Uint8Array): Promise<void>
  writeText(uri: string, text: string): Promise<void>
  /** Null only when the file is missing. A read that fails throws, because "absent" and "could not
   *  be read" lead the store to opposite decisions about deleting the cache. */
  readText(uri: string): Promise<string | null>
  fileExists(uri: string): Promise<boolean>
  /** Recursive, and a no-op when the path is missing. */
  delete(uri: string): Promise<void>
  /** Renames a directory. The destination must not exist: expo moves a directory *into* an existing
   *  destination rather than over it. */
  moveDirectory(fromUri: string, toUri: string): Promise<void>
}

<<<<<<< HEAD
export type GenerationFileListing = {
  readonly name: string
  readonly size: number
  readonly modificationTime: number | null
}

export type DeviceStoreFileSystem = Pick<
  GenerationFileSystem,
  'list' | 'writeBytes' | 'fileExists' | 'delete'
> & {
  readBytes(uri: string): Promise<Uint8Array | null>
  listFiles(uri: string): Promise<readonly GenerationFileListing[]>
  summarizeDirectory(uri: string): Promise<{ size: number; entryCount: number }>
  moveFile(fromUri: string, toUri: string): Promise<void>
}

const FILE_URI_PREFIX = 'file://'

/**
 * The `file://` uri the store works in, as the absolute path the native shell view requires.
 *
 * The two sides speak different dialects of the same location: `expo-file-system` hands out uris,
 * and both native loaders refuse anything that does not start with `/`. Percent-decoded because a
 * uri escapes what a path spells literally, and left alone when it is already a path so a caller
 * cannot double-decode one.
 */
export function generationDirectoryPath(uri: string): string {
  if (!uri.startsWith(FILE_URI_PREFIX)) {
    return uri
  }
  return decodeURIComponent(uri.slice(FILE_URI_PREFIX.length))
}

export function createExpoGenerationFileSystem(): GenerationFileSystem & DeviceStoreFileSystem {
=======
export function createExpoGenerationFileSystem(): GenerationFileSystem {
>>>>>>> zpyoung/port-phone-core-a
  const shell = requireOptionalNativeModule<{ generationStoreDirectory?: () => string }>(
    'QuirkyMobileWebShell'
  )
  let rootUri: string | undefined
  try {
    rootUri = shell?.generationStoreDirectory?.()
  } catch {
    // Retain the legacy cache when the native migration did not finish.
  }
  return {
    rootUri: rootUri ?? new Directory(Paths.cache, MOBILE_WEB_CACHE_DIRECTORY_NAME).uri,
    async list(uri) {
      const directory = new Directory(uri)
      if (!directory.exists) {
        return []
      }
      return directory
        .list()
        .map((entry) => ({ name: entry.name, isDirectory: entry instanceof Directory }))
    },
    async createDirectory(uri) {
      new Directory(uri).create({ intermediates: true, idempotent: true })
    },
    async writeBytes(uri, bytes) {
      const file = new File(uri)
      file.create({ intermediates: true, overwrite: true })
      file.write(bytes)
    },
    async writeText(uri, text) {
      const file = new File(uri)
      file.create({ intermediates: true, overwrite: true })
      file.write(text)
    },
    async readText(uri) {
      const file = new File(uri)
      // The throw is deliberate: iOS data protection and I/O errors reach the store as failures
      // rather than as a missing file.
      return file.exists ? await file.text() : null
    },
    async readBytes(uri) {
      const file = new File(uri)
      return file.exists ? await file.bytes() : null
    },
    async listFiles(uri) {
      const directory = new Directory(uri)
      return directory.exists
        ? directory.list().flatMap((entry) =>
            entry instanceof File
              ? [{ name: entry.name, size: entry.size, modificationTime: entry.modificationTime }]
              : []
          )
        : []
    },
    async summarizeDirectory(uri) {
      const directory = new Directory(uri)
      if (!directory.exists) {
        return { size: 0, entryCount: 0 }
      }
      const info = directory.info()
      return { size: info.size ?? 0, entryCount: info.files?.length ?? 0 }
    },
    async moveFile(fromUri, toUri) {
      new File(fromUri).move(new File(toUri))
    },
    async fileExists(uri) {
      return new File(uri).exists
    },
    async delete(uri) {
      const directory = new Directory(uri)
      if (directory.exists) {
        directory.delete()
        return
      }
      const file = new File(uri)
      if (file.exists) {
        file.delete()
      }
    },
    async moveDirectory(fromUri, toUri) {
      new Directory(fromUri).move(new Directory(toUri))
    }
  }
}
