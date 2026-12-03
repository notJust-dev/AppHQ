import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { LogOut } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { signOutFn } from '@/fns/auth'

/** Signs out of the dashboard, in Settings › Account. */
export function SignOutButton() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const signOut = useServerFn(signOutFn)
  const [pending, setPending] = useState(false)

  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={async () => {
        setPending(true)
        try {
          // Both ways in: the password session here, and the account session, if any. Signing
          // out of an account that isn't signed in changes nothing.
          await signOut()
          await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(
            () => undefined,
          )
          queryClient.clear()
          await router.navigate({ to: '/login' })
        } finally {
          setPending(false)
        }
      }}
    >
      {pending ? <Spinner /> : <LogOut />}
      Sign out
    </Button>
  )
}
