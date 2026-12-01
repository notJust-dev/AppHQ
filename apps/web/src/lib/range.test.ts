import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { dashboardSearchMiddlewares, dashboardSearchSchema, presetDates, resolveRange } from './range'

const APP = '0b9c2f4e-6d1a-4c3b-9e2f-7a8b9c0d1e2f'
const OTHER = '5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b'

/**
 * A dashboard like the real one, opened at `address`: the layout's search params over a few
 * pages. Returns where a link leads from there.
 */
function dashboardAt(address: string) {
  const root = createRootRoute({
    validateSearch: dashboardSearchSchema,
    search: { middlewares: dashboardSearchMiddlewares },
  })
  const page = (path: string) => createRoute({ getParentRoute: () => root, path })
  const router = createRouter({
    routeTree: root.addChildren([page('/'), page('/social'), page('/store')]),
    history: createMemoryHistory({ initialEntries: [address] }),
  })
  // `buildLocation` is typed for the real dashboard's pages; this router has its own few.
  const build = router.buildLocation as unknown as (link: Link & { _includeValidateSearch?: boolean }) => { href: string }

  return (link: Link) => {
    const written = build(link).href
    // Navigating also validates the search, which fills in the default range before the
    // middlewares see it. The address a link shows has to be the one it leads to.
    const committed = build({ ...link, _includeValidateSearch: true }).href
    expect(committed).toBe(written)
    return written
  }
}

type Search = Record<string, unknown>
interface Link {
  to: string
  search?: Search | ((previous: Search) => Search)
}

describe('the dashboard search params', () => {
  it('keeps the app and range on a link that names neither', () => {
    const link = dashboardAt(`/social?range=7d&app=${APP}`)
    expect(link({ to: '/store' })).toBe(`/store?range=7d&app=${APP}`)
    expect(link({ to: '/store', search: {} })).toBe(`/store?range=7d&app=${APP}`)
  })

  it('keeps the default range out of the address, so the bare address stays bare', () => {
    expect(dashboardAt('/social')({ to: '/' })).toBe('/')
    expect(dashboardAt('/social?range=28d')({ to: '/' })).toBe('/')
    expect(dashboardAt(`/social?app=${APP}`)({ to: '/store' })).toBe(`/store?app=${APP}`)
  })

  it('goes back to the default range when a link names it', () => {
    const link = dashboardAt(`/social?range=7d&app=${APP}`)
    expect(link({ to: '.', search: (previous) => ({ ...previous, range: '28d' }) })).toBe(`/social?app=${APP}`)
    expect(link({ to: '/store', search: { range: '28d' } })).toBe(`/store?app=${APP}`)
  })

  it('takes another range or app from the link that names one', () => {
    const link = dashboardAt(`/social?range=7d&app=${APP}`)
    expect(link({ to: '/store', search: { range: '90d' } })).toBe(`/store?range=90d&app=${APP}`)
    expect(link({ to: '/store', search: (previous) => ({ ...previous, app: OTHER }) })).toBe(
      `/store?range=7d&app=${OTHER}`,
    )
  })

  it('drops the app when a link clears it', () => {
    const link = dashboardAt(`/social?range=7d&app=${APP}`)
    expect(link({ to: '.', search: (previous) => ({ ...previous, app: undefined }) })).toBe('/social?range=7d')
  })

  it('falls back to 28 days and every app when the address makes no sense', () => {
    expect(dashboardAt('/social?range=forever&app=not-an-id')({ to: '/store' })).toBe('/store')
  })

  it('keeps chosen days from page to page, and drops them for a named range', () => {
    const link = dashboardAt(`/social?from=2026-10-01&to=2026-10-31&app=${APP}`)
    expect(link({ to: '/store' })).toBe(`/store?from=2026-10-01&to=2026-10-31&app=${APP}`)
    expect(link({ to: '.', search: (previous) => ({ ...previous, range: '7d', from: undefined, to: undefined }) })).toBe(
      `/social?app=${APP}&range=7d`,
    )
  })
})

// Mid-morning on Dec 15, 2026 (UTC): the last complete day is the 14th.
const NOW = new Date('2026-12-15T09:30:00Z')

describe('the named ranges', () => {
  it('end yesterday', () => {
    expect(presetDates('7d', NOW)).toEqual({ from: '2026-12-08', to: '2026-12-14' })
    expect(presetDates('28d', NOW)).toEqual({ from: '2026-11-17', to: '2026-12-14' })
    expect(presetDates('12m', NOW)).toEqual({ from: '2025-12-15', to: '2026-12-14' })
  })

  it('follow the calendar for months and the year', () => {
    expect(presetDates('this-month', NOW)).toEqual({ from: '2026-12-01', to: '2026-12-14' })
    expect(presetDates('last-month', NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(presetDates('ytd', NOW)).toEqual({ from: '2026-01-01', to: '2026-12-14' })
  })

  it('have no days for this month on the 1st, or the year on Jan 1', () => {
    const firstOfMonth = new Date('2026-12-01T09:00:00Z')
    expect(presetDates('this-month', firstOfMonth)).toBeNull()
    expect(presetDates('last-month', firstOfMonth)).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    const newYear = new Date('2027-01-01T09:00:00Z')
    expect(presetDates('ytd', newYear)).toBeNull()
    expect(presetDates('last-month', newYear)).toEqual({ from: '2026-12-01', to: '2026-12-31' })
  })
})

describe('the range a page shows', () => {
  it('is the named one, with its length', () => {
    expect(resolveRange({ range: 'last-month' }, NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30', preset: 'last-month', days: 30 })
  })

  it('is the chosen days when the address has both ends', () => {
    expect(resolveRange({ range: '7d', from: '2026-10-01', to: '2026-10-31' }, NOW)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
      preset: null,
      days: 31,
    })
    expect(resolveRange({ range: '7d', from: '2026-10-01' }, NOW).preset).toBe('7d')
  })

  it('stops chosen days at yesterday, and ignores them when they run backwards or start after it', () => {
    expect(resolveRange({ range: '28d', from: '2026-12-10', to: '2027-01-10' }, NOW)).toMatchObject({ from: '2026-12-10', to: '2026-12-14' })
    expect(resolveRange({ range: '28d', from: '2026-10-31', to: '2026-10-01' }, NOW).preset).toBe('28d')
    expect(resolveRange({ range: '28d', from: '2026-12-15', to: '2026-12-20' }, NOW).preset).toBe('28d')
  })

  it('falls back to 28 days when a named range has no days yet', () => {
    expect(resolveRange({ range: 'this-month' }, new Date('2026-12-01T09:00:00Z'))).toMatchObject({ preset: '28d', to: '2026-11-30' })
  })

  it('ignores dates in the address that are not dates', () => {
    const search = dashboardSearchSchema.parse({ range: '7d', from: 'yesterday', to: '2026-13-45' })
    expect(search).toEqual({ range: '7d', from: undefined, to: undefined })
  })
})
