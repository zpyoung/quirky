import {
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY
} from './file-write-disk-precondition'
import {
  STAGED_BINARY_FILE_SAVE_RUNTIME_CAPABILITY,
  STAGED_FILE_SAVE_RUNTIME_CAPABILITY,
  STAGED_FILE_UPLOAD_RUNTIME_CAPABILITY
} from './staged-file-save'
import {
  TERMINAL_PATH_IN_PLACE_FILES_RUNTIME_CAPABILITY,
  TERMINAL_PATH_SCOPED_IN_PLACE_RUNTIME_CAPABILITY
} from './runtime-file-contracts'

// Why: older runtimes strip mutation owner fields, so clients must fence writes before RPC.
export const FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY = 'files.mutation-ownership.v1' as const
export const FILE_MUTATION_OWNERSHIP_UPDATE_REQUIRED_MESSAGE =
  'Remote file changes require a newer Quirky server. Update the HUB and try again.'

// Why: older hosts drop `offset`/`limit` and answer with the whole folder.
export const FILE_READ_DIR_PAGED_RUNTIME_CAPABILITY = 'files.readDir.paged.v1' as const

// Why: older hosts read a granted file only whole and as text, so paging or streaming one needs these methods.
export const TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY =
  'files.readTerminalArtifactChunk.v1' as const

export const MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY = 'files.mobile-search.v1'
export const MOBILE_FILE_MUTATION_RUNTIME_CAPABILITY = 'files.mobile-mutation.v1'

export const FILES_RUNTIME_CAPABILITIES = [
  'files.pathsExist',
  'files.resolve-terminal-path.cross-workspace.v1',
  'files.resolve-terminal-path.absolute-files.v1',
  TERMINAL_PATH_IN_PLACE_FILES_RUNTIME_CAPABILITY,
  TERMINAL_PATH_SCOPED_IN_PLACE_RUNTIME_CAPABILITY,
  FILE_READ_DIR_PAGED_RUNTIME_CAPABILITY,
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY,
  FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY,
  MOBILE_FILE_SEARCH_RUNTIME_CAPABILITY,
  MOBILE_FILE_MUTATION_RUNTIME_CAPABILITY,
  STAGED_FILE_SAVE_RUNTIME_CAPABILITY,
  STAGED_BINARY_FILE_SAVE_RUNTIME_CAPABILITY,
  STAGED_FILE_UPLOAD_RUNTIME_CAPABILITY,
  TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY
] as const
