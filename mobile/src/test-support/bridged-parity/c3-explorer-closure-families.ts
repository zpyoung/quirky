import type { PageClosurePins } from './page-closure'

/** The file explorer's share of C3. */
export const C3_EXPLORER_CLOSURE_FAMILIES: PageClosurePins = {
  'files.explorer-screen': {
    'files-explorer-legacy-fallback': 'identical',
    'files-explorer-readdir': 'identical',
    'matrix-files.explorer-screen-files.list-1': 'result-absent-settlement',
    'matrix-files.explorer-screen-files.readdir-1': 'result-absent-settlement'
  }
}
