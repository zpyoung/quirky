import { z } from 'zod'
import { fileItem } from '../../shared/plugins/file-references'
import { sealedHandles, type SealedHandles } from './sealed-handle'

const externalFile = z.strictObject({
  path: z.string().startsWith('/'),
  item: fileItem,
  /** Tells a folder from another one put in its place. Saving a file replaces it, so files have none. */
  inode: z.string().optional()
})
export type ExternalFile = z.infer<typeof externalFile>

export type ExternalFileHandles = SealedHandles<ExternalFile>

export const externalFileHandles = (keyFile: string): ExternalFileHandles =>
  sealedHandles(keyFile, 'file-reference', externalFile)
