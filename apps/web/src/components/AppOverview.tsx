import { useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { AppFlow, canDrawFlow } from '@/components/AppFlow'
import { AppFunnel, canDrawFunnel } from '@/components/AppFunnel'
import { DownloadsByStore } from '@/components/DownloadsByStore'
import { Panel } from '@/components/Panel'
import { PostsPanel } from '@/components/PostsTable'
import { Timeline } from '@/components/Timeline'
import { POSTS_LIMIT } from '@/fns/portfolio'
import { formatCount } from '@/lib/format'
import { appsQuery, flowQuery, postsQuery, timelineQuery } from '@/lib/queries'

const SOCIAL = new Set(['tiktok', 'instagram', 'facebook', 'youtube'])

/** How many posts the overview ranks; the rest are on Social › Posts. */
const TOP_POSTS = 5

type PostList = Parameters<typeof PostsPanel>[0]['posts']

/**
 * The posts by download lift, highest first. Posts with no lift to measure (too recent, no
 * baseline) go after, most viewed first, so a range of only recent posts still shows some.
 */
function rankByLift(posts: PostList): PostList {
  const liftOf = (post: PostList[number]) => (post.downloadLift.status === 'ok' ? post.downloadLift.change : null)
  return [...posts].sort((a, b) => {
    const liftA = liftOf(a)
    const liftB = liftOf(b)
    if (liftA !== null && liftB !== null) return liftB - liftA
    if (liftA !== null) return -1
    if (liftB !== null) return 1
    return b.views - a.views
  })
}

/** One app's numbers over the range, and the posts published in it. */
export function AppOverview({ appId, dates }: { appId: string; dates: { from: string; to: string } }) {
  const { data } = useSuspenseQuery(timelineQuery(appId, dates))
  const { data: posts } = useSuspenseQuery(postsQuery(appId, dates))
  const { data: flow } = useSuspenseQuery(flowQuery(appId, dates))
  const { data: apps } = useSuspenseQuery(appsQuery())
  // The page's loader has already sent an unknown app back to every app.
  if (!data) return null
  const app = apps.find((entry) => entry.id === appId)
  // The sources something feeds this app from, e.g. `app_store` or `tiktok`.
  const connected = new Set(app?.assets.map((asset) => asset.source))
  const hasSocialAccount = [...connected].some((source) => SOCIAL.has(source))
  const topPosts = rankByLift(posts)

  return (
    <>
      <Timeline
        days={data.days}
        series={data.series}
        posts={posts}
        connected={connected}
        tiktokDailyFrom={data.tiktokDailyFrom ?? null}
      />
      {/* Hidden while neither can draw, as for an app with only a store connected. */}
      {flow && (canDrawFunnel(flow) || canDrawFlow(flow)) && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Panel
            title="Funnel"
            description="Totals over the range. Widths are on a log scale, so every stage shows; the numbers are exact. Stages are counted over the same days, not person by person."
          >
            <AppFunnel flow={flow} />
          </Panel>
          <Panel
            title="Where downloads went"
            description="Experimental. Downloads by store, the trials and paid subscriptions that followed, and what became of the trials started in the range. Widths are to scale."
          >
            <AppFlow flow={flow} />
          </Panel>
        </div>
      )}
      <DownloadsByStore timeline={data} />
      <PostsPanel
        title="Top posts"
        description="The posts followed by the biggest jump in downloads."
        posts={topPosts}
        sortBy="lift"
        limit={TOP_POSTS}
        label="The posts of this range with the highest download lift"
        empty={<NoPosts hasSocialAccount={hasSocialAccount} appId={appId} />}
        footer={
          posts.length > 0 ? (
            <Link
              to="/social/posts"
              search={(previous) => previous}
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
            >
              All {posts.length >= POSTS_LIMIT ? `${formatCount(POSTS_LIMIT)}+` : formatCount(posts.length)} posts
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          ) : undefined
        }
      />
    </>
  )
}

function NoPosts(props: { hasSocialAccount: boolean; appId: string }) {
  return (
    <p className="px-5 py-6 text-muted-foreground">
      {props.hasSocialAccount ? (
        'No posts were published in this range.'
      ) : (
        <>
          No social account is linked to this app yet.{' '}
          <Link
            to="/settings/apps/$appId"
            params={{ appId: props.appId }}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Link one in Settings
          </Link>
        </>
      )}
    </p>
  )
}
