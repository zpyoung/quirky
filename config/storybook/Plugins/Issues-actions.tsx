import { useState } from 'react'
import type { StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { DebateExportSheet } from '@/components/chat/consult/DebateExportSheet'
import type { DebateExportDraft, DebateDestination } from '@/components/chat/consult/use-consult'
import { Button } from '@/components/ui/button'
import { renderIssuesPanel } from '../issues.stories'
import { previewDecision } from '../issue-samples'

export const pluginKey = 'quirky.issues'
export const generation = 'storybook-issues'

const destination: DebateDestination = {
  pluginKey,
  generation,
  projectKey: 'project:p-quirky',
  title: 'Save as decision'
}
const initialDraft: DebateExportDraft = {
  title: 'Retain detail on narrow screens',
  context: previewDecision.context,
  summary: previewDecision.decision,
  openPoints: previewDecision.consequences
}

export function SaveDecision({ id, globals }: { id: string; globals: Record<string, unknown> }) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<DebateExportDraft>()
  return saved ? (
    renderIssuesPanel({ screen: 'Decisions', exportedDraft: saved }, { id, globals })
  ) : (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {destination.title}
      </Button>
      {open && (
        <DebateExportSheet
          open={open}
          destination={destination}
          initial={initialDraft}
          onOpenChange={setOpen}
          onSave={async (draft) => {
            setSaved(draft)
            return true
          }}
        />
      )}
    </>
  )
}

export const playSaveDecision: NonNullable<StoryObj['play']> = async ({
  canvas,
  canvasElement,
  userEvent
}) => {
  const trigger = canvas.getByRole('button', { name: 'Save as decision' })
  await userEvent.click(trigger)
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
    name: 'Save as decision'
  })
  const sheet = within(dialog)
  const title = sheet.getByRole('textbox', { name: 'Title' })
  await expect(title).toHaveValue(initialDraft.title)
  await userEvent.clear(title)
  await expect(sheet.getByRole('button', { name: 'Save as decision' })).toBeDisabled()
  await userEvent.click(sheet.getByRole('button', { name: 'Cancel' }))
  await userEvent.click(trigger)
  const reopened = within(
    await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Save as decision'
    })
  )
  await expect(reopened.getByRole('textbox', { name: 'Title' })).toHaveValue(initialDraft.title)
  await userEvent.click(reopened.getByRole('button', { name: 'Save as decision' }))
  await expect(await canvas.findByTitle('Issues')).toBeVisible()
}
