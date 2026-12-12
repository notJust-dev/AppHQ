import { Link } from '@tanstack/react-router'
import { arc, pie } from 'd3-shape'
import { useMemo, useState } from 'react'
import { Private } from '@/components/Private'
import { formatMoney } from '@/lib/format'
import { shareLabel, type ColoredSlice, type RevenueSlice } from '@/lib/revenue-slices'
import { cn } from '@/lib/utils'

/** The box the ring is drawn in; it scales with the element. */
const SIZE = 180
const OUTER = SIZE / 2 - 2
const INNER = OUTER - 24

const keyOf = (slice: RevenueSlice) => slice.appId ?? 'other'

/**
 * Revenue split by app: a ring in the apps' colours with the total in its middle, and a legend that
 * names each slice.
 * Pointing at a slice or its row, or focusing the row's link, puts that app in the middle. That
 * is drawn here rather than in a chart tooltip so privacy mode can blur the name.
 */
export function RevenueDonut({ slices }: { slices: ColoredSlice[] }) {
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const active = slices.find((slice) => keyOf(slice) === activeKey)
  const total = slices.reduce((sum, slice) => sum + slice.revenue, 0)

  const paths = useMemo(() => {
    const draw = arc<{ startAngle: number; endAngle: number }>().innerRadius(INNER).outerRadius(OUTER)
    // The slices come sorted; keep their order, clockwise from the top.
    return pie<RevenueSlice>().value((slice) => slice.revenue).sort(null)(slices).map((angles) => draw(angles) ?? '')
  }, [slices])

  return (
    <div className="@container flex h-full items-center">
      <div className="flex w-full flex-col items-center justify-center gap-x-5 gap-y-5 @sm:flex-row @2xl:gap-x-12">
        <div className="relative size-40 shrink-0 @md:size-45">
          {/* The legend beside it says the same in text. */}
          <svg viewBox={`${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}`} className="size-full" aria-hidden="true">
            {slices.map((slice, index) => (
              <path
                key={keyOf(slice)}
                d={paths[index]}
                fill={slice.color}
                // A hairline of the panel colour keeps neighbouring slices apart.
                stroke="var(--card)"
                strokeWidth={2}
                strokeLinejoin="round"
                className={cn('transition-opacity', active && active !== slice && 'opacity-35')}
                onPointerEnter={() => setActiveKey(keyOf(slice))}
                onPointerLeave={() => setActiveKey(null)}
              />
            ))}
          </svg>
          <div className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center text-center" aria-hidden="true">
            <span className="figures text-xl leading-tight font-semibold tracking-tight">{formatMoney(active?.revenue ?? total)}</span>
            <span className="max-w-28 truncate text-xs text-muted-foreground">
              {active ? <SliceName slice={active} /> : 'Total'}
            </span>
            {active && <span className="figures text-xs text-muted-foreground">{shareLabel(active)}</span>}
          </div>
        </div>

        <ul className="w-full min-w-0 max-w-sm flex-1 text-sm">
          {slices.map((slice) => (
            <li
              key={keyOf(slice)}
              className={cn('flex items-center gap-2 rounded-md px-2 py-1.5', active === slice && 'bg-muted')}
              onPointerEnter={() => setActiveKey(keyOf(slice))}
              onPointerLeave={() => setActiveKey(null)}
              onFocus={() => setActiveKey(keyOf(slice))}
              onBlur={() => setActiveKey(null)}
            >
              <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: slice.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">
                {slice.appId === null ? (
                  <SliceName slice={slice} />
                ) : (
                  <Link
                    to="."
                    search={(previous: Record<string, unknown>) => ({ ...previous, app: slice.appId ?? undefined })}
                    className="hover:underline hover:underline-offset-4"
                  >
                    <SliceName slice={slice} />
                  </Link>
                )}
              </span>
              <span className="figures">{formatMoney(slice.revenue)}</span>
              <span className="figures w-9 text-right text-muted-foreground">{shareLabel(slice)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** "Other" gives nothing away, so only an app's own name is private. */
function SliceName({ slice }: { slice: RevenueSlice }) {
  return slice.other ? 'Other apps' : <Private>{slice.label}</Private>
}
