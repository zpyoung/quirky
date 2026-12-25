/** A setting this host can't offer, with the reason in view instead of in a tooltip. */
export function UnavailableSettingRow({
  label,
  reason
}: {
  label: string
  reason: string
}): React.JSX.Element {
  return (
    <div role="note" aria-label={label} className="space-y-1">
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
      <p className="text-xs text-muted-foreground">{reason}</p>
    </div>
  )
}
