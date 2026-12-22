/** GET one repository path from the Actions API; throws on any non-2xx response or timeout. */
export async function readActionsApi(path, env = process.env, timeoutMs = 30_000) {
  const response = await fetch(
    `${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}/${path}`,
    {
      headers: {
        Authorization: `Bearer ${env.GH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      signal: AbortSignal.timeout(timeoutMs)
    }
  )
  if (!response.ok) {
    throw new Error(`Actions API: ${response.status}`)
  }
  return response.json()
}
