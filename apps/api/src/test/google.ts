/**
 * Stands in for Google's revoke endpoint with one person's grant behind several tokens: the first
 * revocation ends it, and Google then calls each of its tokens invalid (400, `invalid_token`).
 * Any other token is refused as a malformed request (400, `invalid_request`). Tokens are invented.
 */
export function oneGoogleGrant(tokens: string[]) {
  let ended = false
  /** The status of each answer, in order. */
  const answers: number[] = []
  const impl = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const token = new URLSearchParams(String(init?.body ?? '')).get('token') ?? ''
    const answer = (status: number, body: unknown) => {
      answers.push(status)
      return new Response(JSON.stringify(body), { status })
    }
    if (!tokens.includes(token)) return answer(400, { error: 'invalid_request', error_description: 'Bad Request' })
    if (ended) return answer(400, { error: 'invalid_token', error_description: 'Token expired or revoked' })
    ended = true
    return answer(200, {})
  }) as typeof fetch
  return { impl, answers }
}
