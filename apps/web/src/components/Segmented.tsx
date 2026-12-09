import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A row of choices, one picked, such as the inbox's status or a store. */
export function Segmented<T extends string>(props: {
  label: string
  value: T
  onChange: (value: T) => void
  options: { value: T; label: ReactNode }[]
}) {
  return (
    <div role="radiogroup" aria-label={props.label} className="flex h-8 w-fit shrink-0 rounded-lg border bg-card p-0.5">
      {props.options.map((option) => {
        const active = props.value === option.value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => props.onChange(option.value)}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground [&_svg]:shrink-0',
              active && 'bg-muted font-medium text-foreground',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
