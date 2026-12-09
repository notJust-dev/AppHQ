import { and, eq, isNotNull } from 'drizzle-orm'
import type { AccountUser } from '../auth/accounts.js'
import type { Db } from '../db/client.js'
import { member, organization, user } from '../db/schema.js'

/**
 * The language people use the dashboard in: their own pick with an account, otherwise their
 * organization's (the dashboard password's, and members' until they pick one). For now it is the
 * language reviews are translated into; the dashboard itself is in English.
 *
 * The organization and account tables have no row-level security and the tenant role can't read
 * them, so these read them as the login, by the organization id the caller already holds.
 */

/**
 * The languages people can pick. Only English for now; each one added here (and in the
 * dashboard's form) works without other changes.
 */
export const LANGUAGES = ['en'] as const
export const DEFAULT_LANGUAGE = 'en'

export async function organizationLanguage(db: Db, organizationId: string): Promise<string> {
  const [row] = await db.select({ language: organization.language }).from(organization).where(eq(organization.id, organizationId)).limit(1)
  return row?.language ?? DEFAULT_LANGUAGE
}

export async function setOrganizationLanguage(db: Db, organizationId: string, language: string): Promise<void> {
  await db.update(organization).set({ language }).where(eq(organization.id, organizationId))
}

/** The language of the person behind a request: their account's, or the organization's. */
export async function languageOf(db: Db, organizationId: string, account: AccountUser | null): Promise<string> {
  return account?.language ?? (await organizationLanguage(db, organizationId))
}

/** Every language used in the organization: its own and each member's pick. */
export async function languagesIn(db: Db, organizationId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ language: user.language })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, organizationId), isNotNull(user.language)))
  const own = await organizationLanguage(db, organizationId)
  return [...new Set([own, ...rows.flatMap((row) => (row.language ? [row.language] : []))])]
}
