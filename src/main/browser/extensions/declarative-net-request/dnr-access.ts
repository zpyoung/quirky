export function hasDeclarativeNetRequestPermission(permissions: ReadonlySet<string>): boolean {
  return (
    permissions.has('declarativeNetRequest') ||
    permissions.has('declarativeNetRequestWithHostAccess')
  )
}
