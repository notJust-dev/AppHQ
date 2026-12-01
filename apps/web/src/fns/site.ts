import { createServerFn } from '@tanstack/react-start'
import { siteConfig } from '@/server/site'

/** Public: whether this is the hosted AppHQ, and where its legal links go. */
export const getSiteConfigFn = createServerFn({ method: 'GET' }).handler(async () => siteConfig())
