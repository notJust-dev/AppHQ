import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { BrandMark, BrandName } from '@/components/Brand'
import { LegalLink } from '@/components/Legal'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useSite } from '@/lib/site'

/**
 * The page around the account forms: the brand, one card with a title, and a line under it. As
 * wide as the sign-in page, so the line about the terms fits on one line on a wide screen; on a
 * narrow one it wraps into lines of even length.
 */
export function AuthPage({ title, children, below }: { title: string; children: ReactNode; below?: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 pb-24">
      <Link to="/" className="flex items-center gap-2.5 self-start">
        <BrandMark className="size-8" />
        <BrandName className="text-lg" />
      </Link>
      <Card className="mt-8 [--card-spacing:--spacing(6)]">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">{children}</CardContent>
      </Card>
      {below && <div className="mt-6 text-center text-sm text-balance text-muted-foreground">{below}</div>}
    </main>
  )
}

const LINK = 'font-medium underline underline-offset-4 hover:text-foreground'

/**
 * Creating an account or signing in is the consent the privacy policy relies on. Names only the
 * legal pages this server has (see server/site.ts), and is left out when it has none.
 */
export function AgreeLine({ className }: { className?: string }) {
  const { privacyUrl, termsUrl } = useSite()
  if (!privacyUrl && !termsUrl) return null
  const terms = termsUrl && (
    <LegalLink href={termsUrl} className={LINK}>
      Terms
    </LegalLink>
  )
  const privacy = privacyUrl && (
    <LegalLink href={privacyUrl} className={LINK}>
      Privacy policy
    </LegalLink>
  )
  return (
    <p className={className}>
      By continuing, you agree to the {terms}
      {terms && privacy && ' and the '}
      {privacy}.
    </p>
  )
}

/** A link in the text of an account page. */
export function TextLink({ to, children }: { to: '/login' | '/sign-up' | '/forgot-password'; children: ReactNode }) {
  return (
    <Link to={to} className={`${LINK} text-foreground`}>
      {children}
    </Link>
  )
}
