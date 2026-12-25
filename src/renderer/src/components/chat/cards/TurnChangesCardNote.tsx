/** One quiet line at the foot of a turn's card. */
export function TurnChangesCardNote({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground first:border-t-0">
      {children}
    </p>
  )
}
