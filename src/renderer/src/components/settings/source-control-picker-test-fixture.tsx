import { useState } from 'react'
import type { AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'

export function SourceControlPickerTestTrigger({
  onValueChange,
  textTask
}: {
  onValueChange: (pick: AgentLaunchPick) => void
  textTask?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>
        Agent
      </button>
      {open && textTask ? (
        <button
          type="button"
          onClick={() => {
            onValueChange({ agent: 'custom' })
            setOpen(false)
          }}
        >
          Custom command
        </button>
      ) : null}
    </>
  )
}
