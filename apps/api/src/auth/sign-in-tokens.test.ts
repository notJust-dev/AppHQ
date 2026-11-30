import { describe, expect, it } from 'vitest'
import { TOKEN, buildTestApp, cookieFrom, ORIGIN, nextAddress } from '../test/auth.js'
import { CLIENT_ADDRESS_HEADER } from './auth.js'

/**
 * A sign-in with Google or GitHub keeps no provider token: the account row holds the provider and
 * the person's id there, and nothing that could call the provider. Tokens are invented.
 */
describe('Sign-in tokens', () => {
  /** A Google sign-in through the real endpoint, with the tokens a provider would hand over. */
  async function signInWithTokens(built: Awaited<ReturnType<typeof buildTestApp>>, email: string) {
    const profile = { email, emailVerified: true }
    const res = await built.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/social',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        origin: ORIGIN,
        'content-type': 'application/json',
        [CLIENT_ADDRESS_HEADER]: nextAddress(),
      },
      payload: JSON.stringify({
        provider: 'google',
        idToken: {
          token: Buffer.from(JSON.stringify(profile)).toString('base64url'),
          accessToken: 'test-provider-access-token',
          refreshToken: 'test-provider-refresh-token',
        },
      }),
    })
    return { res, cookie: cookieFrom(res.headers['set-cookie']) }
  }

  const tokensOf = (row: Record<string, unknown> | undefined) => ({
    accessToken: row?.accessToken ?? null,
    refreshToken: row?.refreshToken ?? null,
    idToken: row?.idToken ?? null,
    accessTokenExpiresAt: row?.accessTokenExpiresAt ?? null,
    refreshTokenExpiresAt: row?.refreshTokenExpiresAt ?? null,
  })
  const none = { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null }

  it('a new sign-in stores no token and still signs in', async () => {
    const built = await buildTestApp()
    const { res, cookie } = await signInWithTokens(built, 'tokens-new@example.com')
    expect(res.statusCode).toBe(200)

    const [row] = built.memory.account
    expect(row).toMatchObject({ providerId: 'google', accountId: 'google-tokens-new@example.com' })
    expect(tokensOf(row)).toEqual(none)

    const signedIn = await built.app.inject({
      method: 'GET',
      url: '/trpc/account.get',
      headers: { authorization: `Bearer ${TOKEN}`, cookie },
    })
    expect(signedIn.statusCode).toBe(200)
    await built.app.close()
  })

  it('signing in again stores none either, and clears any left from before', async () => {
    const built = await buildTestApp()
    await signInWithTokens(built, 'tokens-again@example.com')
    // As stored before AppHQ stopped keeping them.
    Object.assign(built.memory.account[0]!, { accessToken: 'old-access', refreshToken: 'old-refresh', idToken: 'old-id' })

    const { res } = await signInWithTokens(built, 'tokens-again@example.com')
    expect(res.statusCode).toBe(200)
    expect(built.memory.account).toHaveLength(1)
    expect(tokensOf(built.memory.account[0])).toEqual(none)
    await built.app.close()
  })

  it('an email sign-up keeps its password hash and signs in', async () => {
    const built = await buildTestApp()
    const { res, cookie } = await built.signUp('tokens-email@example.com', 'a-test-password-1')
    expect(res.statusCode).toBe(200)
    const [row] = built.memory.account
    expect(row?.providerId).toBe('credential')
    expect(typeof row?.password).toBe('string')
    expect(tokensOf(row)).toEqual(none)

    const again = await built.post('/sign-in/email', { email: 'tokens-email@example.com', password: 'a-test-password-1' })
    expect(again.statusCode).toBe(200)
    expect(cookie).toMatch(/session_token=/)
    await built.app.close()
  })
})
