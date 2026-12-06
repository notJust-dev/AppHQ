import { describe, expect, it } from 'vitest'
import { accessLostLine, brokenIntegrations, foundLine, isBroken, newAssets } from './attention'

const NOW = Date.parse('2026-03-10T12:00:00Z')
const connection = (provider: string, status = 'ok', expiresAt: string | null = null) => ({ provider, status, expiresAt })

describe('newAssets', () => {
  it('keeps store apps and projects that have no app and were not seen', () => {
    const assets = [
      { id: 'linked', appId: 'app-1', ignored: false, kind: 'ios_app' },
      { id: 'new', appId: null, ignored: false, kind: 'ios_app' },
      { id: 'project', appId: null, ignored: false, kind: 'revenuecat_project' },
      { id: 'seen', appId: null, ignored: true, kind: 'android_app' },
      { id: 'social', appId: null, ignored: false, kind: 'tiktok_account' },
      { id: 'website', appId: null, ignored: false, kind: 'search_console_site' },
    ]
    expect(newAssets(assets).map((asset) => asset.id)).toEqual(['new', 'project'])
  })
})

describe('isBroken', () => {
  it('follows the status the API reports', () => {
    expect(isBroken(connection('tiktok'), NOW)).toBe(false)
    expect(isBroken(connection('tiktok', 'needs_reauth'), NOW)).toBe(true)
    expect(isBroken(connection('app_store', 'error'), NOW)).toBe(true)
  })

  it('counts an Instagram sign-in past its end before a sync has marked it', () => {
    expect(isBroken(connection('instagram', 'ok', '2026-03-09T00:00:00Z'), NOW)).toBe(true)
    expect(isBroken(connection('instagram', 'ok', '2026-03-20T00:00:00Z'), NOW)).toBe(false)
  })

  it('ignores the expiry of access tokens that renew themselves', () => {
    expect(isBroken(connection('tiktok', 'ok', '2026-03-09T00:00:00Z'), NOW)).toBe(false)
    expect(isBroken(connection('youtube', 'ok', '2026-03-09T00:00:00Z'), NOW)).toBe(false)
  })
})

describe('brokenIntegrations', () => {
  it('names each integration once, however many of its connections broke', () => {
    const families = [
      { family: 'meta' as const, accounts: [connection('facebook', 'needs_reauth'), connection('instagram', 'needs_reauth')] },
      { family: 'tiktok' as const, accounts: [connection('tiktok')] },
      { family: 'youtube' as const, accounts: [] },
      { family: 'app_store' as const, accounts: [connection('app_store', 'error')] },
    ]
    expect(brokenIntegrations(families, NOW)).toEqual(['meta', 'app_store'])
  })
})

describe('foundLine', () => {
  const asset = (kind: string) => ({ kind })

  it('calls store apps apps', () => {
    expect(foundLine([asset('ios_app'), asset('android_app'), asset('ios_app')])).toBe('3 new apps found')
    expect(foundLine([asset('ios_app')])).toBe('1 new app found')
  })

  it('names RevenueCat projects, and a mix', () => {
    expect(foundLine([asset('revenuecat_project')])).toBe('1 new RevenueCat project found')
    expect(foundLine([asset('ios_app'), asset('revenuecat_project')])).toBe('2 new apps and projects found')
  })
})

describe('accessLostLine', () => {
  it('says nothing while access works', () => {
    expect(accessLostLine({ accessLostAt: null, deletesAt: null })).toBeNull()
  })

  it('says since when access is lost', () => {
    expect(accessLostLine({ accessLostAt: '2026-11-29T08:30:00.000Z', deletesAt: null })).toBe('Access lost since Nov 29, 2026.')
  })

  it('names the day a YouTube channel’s data goes, in UTC', () => {
    expect(accessLostLine({ accessLostAt: '2026-11-29T23:30:00.000Z', deletesAt: '2026-12-27T23:30:00.000Z' })).toBe(
      'Access lost since Nov 29, 2026. Its data will be deleted on Dec 27, 2026 unless it is connected again.',
    )
  })
})
