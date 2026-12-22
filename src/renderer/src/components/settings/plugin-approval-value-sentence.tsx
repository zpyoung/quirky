const SLOT = '\u0000'

/** A translated sentence around one path or command: only that value may break anywhere, so the
 *  words wrap as words wherever the translation puts it. */
export function PluginApprovalValueSentence({
  sentence,
  value
}: {
  /** Returns the whole translated sentence with `value` in its placeholder. */
  sentence: (value: string) => string
  value: string
}): React.JSX.Element {
  const parts = sentence(SLOT).split(SLOT)
  if (parts.length !== 2) {
    return <>{sentence(value)}</>
  }
  return (
    <>
      {parts[0]}
      <span className="break-all">{value}</span>
      {parts[1]}
    </>
  )
}
