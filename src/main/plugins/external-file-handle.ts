import { z } from 'zod'
import { fileItem } from '../../shared/plugins/file-references'
import { sealedReferences, type SealedReferences } from './sealed-reference'

const externalFile = z.strictObject({
  path: z.string().startsWith('/'),
  item: fileItem,
  /** Tells a folder from another one put in its place. Saving a file replaces it, so files have none. */
  inode: z.string().optional()
})
export type ExternalFile = z.infer<typeof externalFile>
export type ExternalFileHandles = SealedReferences<ExternalFile>

export const externalFileHandles = (keyFile: string): ExternalFileHandles =>
  sealedReferences(keyFile, 'file-reference', externalFile)
