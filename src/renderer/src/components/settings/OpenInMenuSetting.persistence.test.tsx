// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { OpenInApplication } from '../../../../shared/ui-chrome-types'
import { OpenInMenuSetting } from './OpenInMenuSetting'

afterEach(cleanup)

it('saves another row without losing an incomplete edit or its saved version', () => {
  const alpha = { id: 'alpha', label: 'Alpha', command: 'alpha' }
  const beta = { id: 'beta', label: 'Beta', command: 'beta' }
  let saved = [alpha, beta]
  function Editor(): React.JSX.Element {
    const [applications, setApplications] = useState<OpenInApplication[]>(saved)
    return (
      <OpenInMenuSetting
        applications={applications}
        updateSettings={({ openInApplications }) => {
          if (openInApplications) {
            saved = openInApplications.map((application) => ({ ...application }))
            setApplications(saved)
          }
        }}
      />
    )
  }
  render(<Editor />)
  for (const edit of screen.getAllByRole('button', { name: 'Edit app' })) {
    fireEvent.click(edit)
  }
  const alphaCommand = screen.getByDisplayValue('alpha')
  fireEvent.change(alphaCommand, { target: { value: '' } })
  fireEvent.blur(alphaCommand)
  const betaCommand = screen.getByDisplayValue('beta')
  fireEvent.change(betaCommand, { target: { value: 'beta --wait' } })
  fireEvent.blur(betaCommand)

  expect(saved).toEqual([alpha, { ...beta, command: 'beta --wait' }])
  expect(alphaCommand).toHaveProperty('value', '')
})
