export function createGuestHistoryVisitCounter(): (
  eventType: string | undefined,
  url: string
) => boolean {
  let committedUrl: string | null = null
  return (eventType, url) => {
    const visit =
      eventType === 'did-navigate' || (eventType === 'did-navigate-in-page' && url !== committedUrl)
    committedUrl = url
    return visit
  }
}
