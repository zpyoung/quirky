import { createHash } from 'node:crypto'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import { UNSAVED_TEXT_MAX_FILE_BYTES } from '../../../../shared/unsaved-text/unsaved-text-protocol'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../ipc/filesystem/local-regular-file-read'

/** One version of a file: its exact bytes, and the text an editor reads from them. */
export type FileVersionSignature = { sha256: string; textSignature: string }

export function signFileVersion(bytes: Buffer): FileVersionSignature {
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    textSignature: getDiskBaselineSignature(bytes.toString('utf8'))
  }
}

/** Whether the path is a regular file that holds exactly this version. */
export async function fileStillHolds(
  filePath: string,
  version: FileVersionSignature
): Promise<boolean> {
  try {
    const { handle, stats } = await openLocalRegularFile(filePath)
    try {
      const bytes = await readLocalFileBounded(handle, UNSAVED_TEXT_MAX_FILE_BYTES, stats.size)
      return signFileVersion(bytes).sha256 === version.sha256
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}
