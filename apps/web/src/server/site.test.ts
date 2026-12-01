import { describe, expect, it } from 'vitest'
import { readSiteConfig } from './site'

describe('the site configuration', () => {
  it('is a plain self-hosted server when nothing is set: no landing page, no legal links', () => {
    expect(readSiteConfig({})).toEqual({ hosted: false, privacyUrl: null, termsUrl: null })
  })

  it('links the built-in legal pages on the hosted AppHQ', () => {
    expect(readSiteConfig({ APPHQ_HOSTED: 'true' })).toEqual({
      hosted: true,
      privacyUrl: '/privacy',
      termsUrl: '/terms',
    })
    expect(readSiteConfig({ APPHQ_HOSTED: ' 1 ' }).hosted).toBe(true)
    expect(readSiteConfig({ APPHQ_HOSTED: 'TRUE' }).hosted).toBe(true)
  })

  it('stays off for anything that is not a clear yes', () => {
    for (const value of ['', 'false', '0', 'no', 'yes please']) {
      expect(readSiteConfig({ APPHQ_HOSTED: value }).hosted).toBe(false)
    }
  })

  it("links the operator's own pages when they are set, hosted or not", () => {
    const own = { PRIVACY_URL: 'https://example.com/privacy', TERMS_URL: ' https://example.com/terms ' }
    expect(readSiteConfig(own)).toEqual({
      hosted: false,
      privacyUrl: 'https://example.com/privacy',
      termsUrl: 'https://example.com/terms',
    })
    expect(readSiteConfig({ ...own, APPHQ_HOSTED: 'true' }).privacyUrl).toBe('https://example.com/privacy')
  })

  it('links only the page that is set', () => {
    expect(readSiteConfig({ TERMS_URL: 'https://example.com/terms' })).toEqual({
      hosted: false,
      privacyUrl: null,
      termsUrl: 'https://example.com/terms',
    })
  })

  it('ignores an address that is not http(s), so it never becomes a script link', () => {
    for (const value of ['javascript:alert(1)', 'not a url', '/privacy', 'ftp://example.com/x']) {
      expect(readSiteConfig({ PRIVACY_URL: value }).privacyUrl).toBeNull()
    }
    expect(readSiteConfig({ APPHQ_HOSTED: 'true', PRIVACY_URL: 'javascript:alert(1)' }).privacyUrl).toBe('/privacy')
  })
})
