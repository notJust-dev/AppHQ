import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { getAppFlowFn, getAppTimelineFn, getOverviewFn, listPostsFn } from '@/fns/portfolio'
import { getRecapFn } from '@/fns/recap'
import {
  accountPermissionsFn,
  getSyncScheduleFn,
  getSyncStatusFn,
  listAccountsFn,
  listAppsFn,
  listSyncRunsFn,
} from '@/fns/settings'
import { listAssetsFn } from '@/fns/assets'
import { listMembersFn } from '@/fns/members'
import { metaSetupFn } from '@/fns/meta'
import { tiktokSetupFn } from '@/fns/tiktok'
import { youtubeSetupFn } from '@/fns/youtube'
import { getMonetisationPerformanceFn, getSocialPerformanceFn, getStorePerformanceFn } from '@/fns/performance'
import {
  appReplyInstructionsFn,
  listReviewsFn,
  replyTemplatesFn,
  reviewAiStatusFn,
  reviewAlertsFn,
  reviewSettingsFn,
  reviewSummaryFn,
  ratingsOverviewFn,
  reviewTrendsFn,
  todoReviewsFn,
} from '@/fns/reviews'
import { getSearchPerformanceFn, searchTopFn } from '@/fns/search'
import { preferencesFn } from '@/fns/preferences'

export const overviewQuery = (dates: { from: string; to: string }) =>
  queryOptions({
    queryKey: ['overview', dates.from, dates.to],
    queryFn: () => getOverviewFn({ data: dates }),
  })

/** The monthly recap; without a month, the current one (the API decides which that is). */
export const recapQuery = (month?: string) =>
  queryOptions({
    queryKey: ['recap', month ?? 'current'],
    queryFn: () => getRecapFn({ data: { month } }),
  })

export const timelineQuery = (appId: string, dates: { from: string; to: string }) =>
  queryOptions({
    queryKey: ['timeline', appId, dates.from, dates.to],
    queryFn: () => getAppTimelineFn({ data: { appId, ...dates } }),
  })

export const flowQuery = (appId: string, dates: { from: string; to: string }) =>
  queryOptions({
    queryKey: ['flow', appId, dates.from, dates.to],
    queryFn: () => getAppFlowFn({ data: { appId, ...dates } }),
  })

/** The posts published in the range: one app's, or every app's without one. */
export const postsQuery = (appId: string | undefined, dates: { from: string; to: string }) =>
  queryOptions({
    queryKey: ['posts', appId ?? 'all', dates.from, dates.to],
    queryFn: () => listPostsFn({ data: { appId, ...dates } }),
  })

export const tiktokSetupQuery = () =>
  queryOptions({ queryKey: ['tiktok-setup'], queryFn: () => tiktokSetupFn() })

export const youtubeSetupQuery = () =>
  queryOptions({ queryKey: ['youtube-setup'], queryFn: () => youtubeSetupFn() })

export const metaSetupQuery = () =>
  queryOptions({ queryKey: ['meta-setup'], queryFn: () => metaSetupFn() })

export const assetsQuery = () => queryOptions({ queryKey: ['assets'], queryFn: () => listAssetsFn() })

export const appsQuery = () => queryOptions({ queryKey: ['apps'], queryFn: () => listAppsFn() })

export const accountsQuery = () =>
  queryOptions({ queryKey: ['accounts'], queryFn: () => listAccountsFn() })

export const accountPermissionsQuery = () =>
  queryOptions({ queryKey: ['account-permissions'], queryFn: () => accountPermissionsFn() })

export const syncStatusQuery = () =>
  queryOptions({ queryKey: ['sync-status'], queryFn: () => getSyncStatusFn() })

export const syncScheduleQuery = () =>
  queryOptions({ queryKey: ['sync-schedule'], queryFn: () => getSyncScheduleFn() })

export const syncRunsQuery = (sources: string[]) =>
  queryOptions({ queryKey: ['sync-runs', sources], queryFn: () => listSyncRunsFn({ data: { sources } }) })

export const membersQuery = () => queryOptions({ queryKey: ['members'], queryFn: () => listMembersFn() })

/** The dates of a performance page, and the app it is limited to, if any. */
type PerformanceInput = { from: string; to: string; appId?: string }

export const socialPerformanceQuery = (input: PerformanceInput) =>
  queryOptions({
    queryKey: ['performance', 'social', input.from, input.to, input.appId ?? 'all'],
    queryFn: () => getSocialPerformanceFn({ data: input }),
  })

export const storePerformanceQuery = (input: PerformanceInput) =>
  queryOptions({
    queryKey: ['performance', 'store', input.from, input.to, input.appId ?? 'all'],
    queryFn: () => getStorePerformanceFn({ data: input }),
  })

export const monetisationPerformanceQuery = (input: PerformanceInput) =>
  queryOptions({
    queryKey: ['performance', 'monetisation', input.from, input.to, input.appId ?? 'all'],
    queryFn: () => getMonetisationPerformanceFn({ data: input }),
  })

export const searchPerformanceQuery = (input: PerformanceInput) =>
  queryOptions({
    queryKey: ['performance', 'search', input.from, input.to, input.appId ?? 'all'],
    queryFn: () => getSearchPerformanceFn({ data: input }),
  })

/** The top queries or pages, read live from Google; kept a few minutes, as Google is slow. */
export const searchTopQuery = (input: PerformanceInput & { dimension: 'query' | 'page' }) =>
  queryOptions({
    queryKey: ['search-top', input.dimension, input.from, input.to, input.appId ?? 'all'],
    queryFn: () => searchTopFn({ data: input }),
    staleTime: 5 * 60_000,
  })

export type SearchPerformance = Awaited<ReturnType<typeof getSearchPerformanceFn>>
export type SocialPerformance = Awaited<ReturnType<typeof getSocialPerformanceFn>>
export type StorePerformance = Awaited<ReturnType<typeof getStorePerformanceFn>>
export type MonetisationPerformance = Awaited<ReturnType<typeof getMonetisationPerformanceFn>>
/** One series of a performance page, whichever page. */
export type PerformanceSeries =
  | SocialPerformance['series'][number]
  | StorePerformance['series'][number]
  | MonetisationPerformance['series'][number]
  | SearchPerformance['series'][number]

export interface ReviewFilters {
  appId?: string
  store?: 'app_store' | 'google_play'
  rating?: number
  /** To do or done; both when left out. */
  status?: 'todo' | 'done'
  /** Words in the title or text, in the original or a translation. */
  search?: string
}

/** The inbox, page by page, newest first. */
export const reviewsQuery = (filters: ReviewFilters) =>
  infiniteQueryOptions({
    queryKey: ['reviews', 'list', filters],
    queryFn: ({ pageParam }) => listReviewsFn({ data: { ...filters, before: pageParam ?? undefined } }),
    initialPageParam: null as { createdAt: string; id: string } | null,
    getNextPageParam: (page) => page.next,
    // While reviews are being translated, the inbox looks again every few seconds.
    refetchInterval: (query) => (query.state.data?.pages[0]?.translating ? 4000 : false),
  })

export const reviewSummaryQuery = (filters: Pick<ReviewFilters, 'appId' | 'store'>) =>
  queryOptions({
    queryKey: ['reviews', 'summary', filters],
    queryFn: () => reviewSummaryFn({ data: filters }),
  })

/** Every app's ratings and waiting reviews, or one app's. */
export const ratingsOverviewQuery = (appId: string | undefined) =>
  queryOptions({ queryKey: ['reviews', 'ratings', appId ?? null], queryFn: () => ratingsOverviewFn({ data: { appId } }) })

/** How many reviews are to do across every app, for the sidebar. */
export const todoReviewsQuery = () =>
  queryOptions({ queryKey: ['reviews', 'todo'], queryFn: () => todoReviewsFn(), staleTime: 60_000 })

/** Reviews over time and by origin, with the stores' own rating. */
export const reviewTrendsQuery = (input: { appId?: string; store?: 'app_store' | 'google_play'; from: string; to: string }) =>
  queryOptions({ queryKey: ['reviews', 'trends', input], queryFn: () => reviewTrendsFn({ data: input }) })

/** Apps whose last week of reviews looks like an attack. */
export const reviewAlertsQuery = (appId: string | undefined) =>
  queryOptions({ queryKey: ['reviews', 'alerts', appId ?? null], queryFn: () => reviewAlertsFn({ data: { appId } }), staleTime: 5 * 60_000 })

/** Whether the API can translate and draft with Claude. */
export const reviewAiStatusQuery = () =>
  queryOptions({ queryKey: ['reviews', 'ai'], queryFn: () => reviewAiStatusFn(), staleTime: 10 * 60_000 })

export const reviewSettingsQuery = () => queryOptions({ queryKey: ['reviews', 'settings'], queryFn: () => reviewSettingsFn() })

/** The visitor's preferences that the API keeps: their language. */
export const preferencesQuery = () => queryOptions({ queryKey: ['preferences'], queryFn: () => preferencesFn() })

export const appReplyInstructionsQuery = () =>
  queryOptions({ queryKey: ['reviews', 'app-instructions'], queryFn: () => appReplyInstructionsFn() })

export const replyTemplatesQuery = () => queryOptions({ queryKey: ['reviews', 'templates'], queryFn: () => replyTemplatesFn() })

export type Review = Awaited<ReturnType<typeof listReviewsFn>>['reviews'][number]
export type ReviewTrends = Awaited<ReturnType<typeof reviewTrendsFn>>
export type ReviewAlert = Awaited<ReturnType<typeof reviewAlertsFn>>['alerts'][number]
export type ReplyTemplate = Awaited<ReturnType<typeof replyTemplatesFn>>[number]
export type ReviewSummary = Awaited<ReturnType<typeof reviewSummaryFn>>
export type RatingsOverview = Awaited<ReturnType<typeof ratingsOverviewFn>>

export type Overview = Awaited<ReturnType<typeof getOverviewFn>>
export type Recap = Awaited<ReturnType<typeof getRecapFn>>

/**
 * Which headline totals rest on reported numbers. An API from before this field existed (for a
 * moment during a deploy, when the dashboard is newer) sends none; every total then counts as
 * reported, as it did before.
 */
export const reportingOf = (value: Overview['reporting'] | undefined): Overview['reporting'] =>
  value ?? { downloads: true, revenue: true, socialViews: true }
export type Timeline = NonNullable<Awaited<ReturnType<typeof getAppTimelineFn>>>
export type AppFlow = NonNullable<Awaited<ReturnType<typeof getAppFlowFn>>>
export type AppSummary = Awaited<ReturnType<typeof listAppsFn>>[number]
export type SyncRun = Awaited<ReturnType<typeof getSyncStatusFn>>[number]
export type SyncSchedule = Awaited<ReturnType<typeof getSyncScheduleFn>>
export type SyncRunDetail = Awaited<ReturnType<typeof listSyncRunsFn>>[number]
export type AccountFamily = Awaited<ReturnType<typeof listAccountsFn>>[number]
export type Post = Awaited<ReturnType<typeof listPostsFn>>[number]
export type TikTokSetup = Awaited<ReturnType<typeof tiktokSetupFn>>
export type MetaSetup = Awaited<ReturnType<typeof metaSetupFn>>
export type YouTubeSetup = Awaited<ReturnType<typeof youtubeSetupFn>>
export type Asset = Awaited<ReturnType<typeof listAssetsFn>>[number]
