import { cn } from '@/lib/utils'

/** How a store rating moved over the period, in stars: a fall is bad, a rise good; nothing when it held or there is no earlier reading to compare. */
export function RatingMove({ value, className }: { value: number | null; className?: string }) {
  if (value === null) return null
  if (value === 0) return null
  const up = value > 0
  return (
    <span
      className={cn('figures inline-flex items-center gap-1 text-xs font-medium tracking-normal', up ? 'text-positive' : 'text-negative', className)}
      aria-label={`${up ? 'up' : 'down'} ${Math.abs(value).toFixed(2)} stars`}
    >
      <svg viewBox="0 0 8 8" className="size-2 fill-current" aria-hidden="true">
        {up ? <path d="M4 1 7.5 7h-7z" /> : <path d="M4 7 .5 1h7z" />}
      </svg>
      <span aria-hidden="true">{Math.abs(value).toFixed(2)}</span>
    </span>
  )
}
