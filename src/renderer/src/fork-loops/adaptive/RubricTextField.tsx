import { useState } from 'react'
import { TextField } from '../LoopLabeledFields'

/** One line, or more for a text that came with line breaks, which a one-line field would drop. */
export function RubricTextField(
  props: Omit<React.ComponentProps<typeof TextField>, 'rows'>
): React.JSX.Element {
  const [hasLines] = useState(() => /[\r\n]/.test(props.value))
  return <TextField {...props} {...(hasLines ? { rows: 3 } : {})} />
}
