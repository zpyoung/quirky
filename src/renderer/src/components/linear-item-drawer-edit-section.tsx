import React from 'react'

import { useLinearIssueEditController } from '@/components/linear-item-drawer-edit-controller'
import { renderLinearIssuePropertiesLayout } from '@/components/linear-item-drawer-edit-properties-layout'
import type { LinearIssueEditSectionProps } from '@/components/linear-item-drawer-types'

export function LinearIssueEditSection(props: LinearIssueEditSectionProps): React.JSX.Element {
  return renderLinearIssuePropertiesLayout(useLinearIssueEditController(props))
}
