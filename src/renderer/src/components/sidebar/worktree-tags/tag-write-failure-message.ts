import { translate } from '@/i18n/i18n'
import { TAG_NAME_MAX } from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { TagWriteResult } from './tag-catalog-store'

/** The user-facing sentence for a failed tag write. */
export function describeTagWriteFailure(result: Extract<TagWriteResult, { ok: false }>): string {
  if (result.code === 'invalid_tag_name') {
    return translate(
      'auto.components.sidebar.worktreeTagActions.invalidName',
      'Tag names need 1 to {{max}} characters.',
      { max: TAG_NAME_MAX }
    )
  }
  if (result.code === 'unsupported_host') {
    return translate(
      'auto.components.sidebar.worktreeTagActions.unsupportedHost',
      'This workspace’s host doesn’t support tags yet.'
    )
  }
  if (result.code === 'host_unreachable') {
    return translate(
      'auto.components.sidebar.worktreeTagActions.hostUnreachable',
      'A host couldn’t be updated. Try again when it reconnects.'
    )
  }
  return (
    result.message ??
    translate('auto.components.sidebar.worktreeTagActions.writeFailed', 'Couldn’t update tags.')
  )
}
