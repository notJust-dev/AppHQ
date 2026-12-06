import { AlertTriangle, CircleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'

/**
 * A state in words. A fine state gets a green dot; a problem gets colour and an icon, so neither
 * rests on colour alone.
 */
export function Status({ tone, children }: { tone: 'ok' | 'off' | 'warn' | 'danger'; children: ReactNode }) {
  if (tone === 'warn' || tone === 'danger') {
    const Icon = tone === 'warn' ? AlertTriangle : CircleAlert
    return (
      <Badge variant={tone === 'warn' ? 'warning' : 'destructive'}>
        <Icon aria-hidden="true" />
        {children}
      </Badge>
    )
  }
  return (
    <Badge variant="outline" className="text-muted-foreground">
      <span
        className={`size-1.5 rounded-full ${tone === 'ok' ? 'bg-positive' : 'border border-faint'}`}
        aria-hidden="true"
      />
      {children}
    </Badge>
  )
}
