import { Star } from 'lucide-react'
import { cn } from '@/lib/utils'

/** A star rating, drawn and said. */
export function Stars({ rating, className }: { rating: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-0.5', className)} role="img" aria-label={`${rating} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((index) => (
        <Star key={index} aria-hidden="true" className={cn('size-3.5', index <= rating ? 'fill-current text-foreground' : 'text-faint')} />
      ))}
    </span>
  )
}
