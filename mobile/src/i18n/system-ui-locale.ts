// Hermes may lack Intl.DateTimeFormat locale data; an empty list lets callers use their default.
export function readDeviceUiLocaleTags(): string[] {
  try {
    const tag = new Intl.DateTimeFormat().resolvedOptions().locale
    return tag ? [tag] : []
  } catch {
    return []
  }
}
