import { GroupingSwitch } from '@/components/GroupingSwitch'
import { PageHeader, type Crumb } from '@/components/PageHeader'
import { RangePicker } from '@/components/RangePicker'
import { formatDay } from '@/lib/format'
import { dayCount, type Dates } from '@/lib/range'

/**
 * The top of a performance page: its name, what it shows, and the range. The app (or all of
 * them) is chosen in the top bar; both live in the address and stay chosen on the next page.
 */
export function PerformanceHeader(props: {
  title: string
  /** The section a subpage sits in, such as Social for Social › Posts. */
  crumbs?: Crumb[]
  description: string
  dates: Dates
  /** Whether the page sets its numbers against the days before; a plain list doesn't. */
  compared?: boolean
  /** Whether the page has charts over time, which the grouping switch is for; a list doesn't. */
  charted?: boolean
}) {
  const compared = props.compared ?? true
  return (
    <PageHeader
      title={props.title}
      crumbs={props.crumbs}
      scoped
      description={
        <>
          {props.description}{' '}
          <span className="whitespace-nowrap">
            {formatDay(props.dates.from)} to {formatDay(props.dates.to)}
            {compared ? `, against the ${dayCount(props.dates)} days before.` : '.'}
          </span>
        </>
      }
      actions={
        <>
          {/* The range first: the groupings offered depend on it. */}
          <RangePicker />
          {(props.charted ?? true) && <GroupingSwitch />}
        </>
      }
    />
  )
}
