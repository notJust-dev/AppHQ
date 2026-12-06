import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { deletionDue, warningDue, DELETE_AFTER_DAYS } from '../connectors/access.js'
import { YOUTUBE } from '../connectors/youtube/config.js'
import { connections, member, organization, syncRuns, user } from '../db/schema.js'
import { reportError } from '../lib/errors.js'
import { accessLostMessage, deletionWarningMessage } from '../mail/messages.js'
import type { Outbox } from '../mail/outbox.js'
import { organizationExists } from '../organizations/delete.js'
import { scopeFor, type Scope } from '../organizations/scope.js'
import { deleteAccountData } from '../services/disconnect.js'
import { checkAccess, type AccessCheckDeps } from './access-check.js'
import { recordRun, withOrganizationLock, type SyncDeps } from './runner.js'
import { isDue } from './schedule.js'

/** The `sync_runs` source of the daily housekeeping. Not shown on the dashboard: its failures go to the log. */
export const HOUSEKEEPING = 'housekeeping'

/** How often each organization's housekeeping runs. */
export const HOUSEKEEPING_EVERY_MS = 24 * 3_600_000

/** How often the API checks whether it is due, and how long it waits after starting. */
const CHECK_EVERY_MS = 5 * 60_000
const FIRST_CHECK_MS = 3 * 60_000

const DAY_MS = 86_400_000

export interface HousekeepingDeps extends SyncDeps, AccessCheckDeps {
  /** Sends the notices; null when no mail server is set up, and then none are sent. */
  outbox: Outbox | null
  /** The dashboard's address (PUBLIC_URL), for the link in the notices. */
  publicUrl: string | null
}

export interface HousekeepingSummary {
  /** Accounts asked about, and how many of them had lost access. */
  checked: number
  lost: number
  /** YouTube channels whose data was deleted. */
  deleted: number
  /** Notices handed to the mail server, one per recipient. */
  sent: number
}

/**
 * One organization's daily housekeeping, which YouTube's API policies call for and which keeps
 * every account's state true even when it is not linked to an app:
 *
 * 1. Checks that each account the sync may not have read today still works (see checkAccess).
 * 2. Deletes the data of every YouTube channel whose access has stayed lost for 28 days, as
 *    disconnecting does but without a revocation: the grant is already gone. No other source is
 *    ever deleted on its own.
 * 3. Tells the organization's owners and admins, once each per loss, that a channel lost access
 *    and when its data will be deleted, and warns them again a week before.
 *
 * Holds the organization's sync lock throughout; the caller takes it.
 */
export async function housekeep(deps: HousekeepingDeps, organizationId: string, now: Date): Promise<HousekeepingSummary> {
  const scope = scopeFor(deps.db, organizationId)
  const checks = await checkAccess(deps, scope, now)
  const results = [...checks.values()].filter((result) => result !== null)
  const deleted = await deleteLostChannels(deps, scope, now)
  const sent = await sendNotices(deps, scope, now)
  return { checked: results.length, lost: results.filter((result) => result === 'needs_reauth').length, deleted, sent }
}

/** YouTube channels lost for 28 days or more: their data goes, as on a disconnect. */
async function deleteLostChannels(deps: HousekeepingDeps, scope: Scope, now: Date): Promise<number> {
  const due = and(
    eq(connections.organizationId, scope.organizationId),
    eq(connections.provider, YOUTUBE),
    eq(connections.status, 'needs_reauth'),
    lte(connections.accessLostAt, new Date(now.getTime() - DELETE_AFTER_DAYS * DAY_MS)),
  )
  const channels = await scope.run((db) => db.select({ id: connections.id }).from(connections).where(due))
  let deleted = 0
  for (const { id } of channels) {
    // Read again, locked, in the unit of work that deletes it: connecting it again in between wins.
    const lostAt = await scope.run(async (tx) => {
      const [channel] = await tx.select().from(connections).where(and(due, eq(connections.id, id))).for('update')
      if (!channel) return null
      await deleteAccountData(scope, channel)
      return channel.accessLostAt
    })
    if (!lostAt) continue
    deleted++
    deps.log.info(`housekeeping: deleted the data of a YouTube channel whose access was lost on ${lostAt.toISOString().slice(0, 10)} and not given back`)
  }
  return deleted
}

/** "December 27, 2026": the UTC day, as the dashboard names it too. */
export const longDate = (date: Date) =>
  date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

/**
 * The two notices of a lost YouTube channel. Each is claimed in the database before it is sent,
 * so it goes once per loss whatever restarts in between; connecting the channel again clears the
 * claims with the loss. Nothing is claimed while there is no mail server or nobody to write to,
 * so a notice still goes out once there is. A message the mail server then refuses is not tried
 * again: the integration page shows the same state and date.
 */
async function sendNotices(deps: HousekeepingDeps, scope: Scope, now: Date): Promise<number> {
  const { outbox, publicUrl } = deps
  if (!outbox || !publicUrl) return 0
  const lost = await scope.run((db) =>
    db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.organizationId, scope.organizationId),
          eq(connections.provider, YOUTUBE),
          eq(connections.status, 'needs_reauth'),
          isNotNull(connections.accessLostAt),
          or(isNull(connections.lostNoticeSentAt), isNull(connections.deletionNoticeSentAt)),
        ),
      ),
  )
  if (lost.length === 0) return 0
  const recipients = await ownersAndAdmins(deps, scope.organizationId)
  if (recipients.length === 0) return 0

  const url = `${publicUrl}/settings/integrations/youtube`
  let sent = 0
  for (const channel of lost) {
    const lostAt = channel.accessLostAt!
    // A week or less before the deletion only the warning goes, even if the first was never sent.
    const warn = now >= warningDue(lostAt)
    if (warn ? channel.deletionNoticeSentAt : channel.lostNoticeSentAt) continue

    const [claimed] = await scope.run((db) =>
      db
        .update(connections)
        .set(
          warn
            ? { deletionNoticeSentAt: now, lostNoticeSentAt: sql`coalesce(${connections.lostNoticeSentAt}, ${now.toISOString()}::timestamptz)` }
            : { lostNoticeSentAt: now },
        )
        .where(
          and(
            eq(connections.organizationId, scope.organizationId),
            eq(connections.id, channel.id),
            eq(connections.status, 'needs_reauth'),
            isNotNull(connections.accessLostAt),
            warn ? isNull(connections.deletionNoticeSentAt) : isNull(connections.lostNoticeSentAt),
          ),
        )
        .returning({ id: connections.id }),
    )
    if (!claimed) continue

    const content = (warn ? deletionWarningMessage : accessLostMessage)({
      channel: channel.displayName ?? 'your YouTube channel',
      deleteOn: longDate(deletionDue(lostAt)),
      url,
    })
    for (const to of recipients) {
      if (outbox.send(warn ? 'deletion warning' : 'access lost notice', { to, ...content })) sent++
    }
  }
  return sent
}

/** The addresses of the organization's owners and admins. Members are not organization data: no row-level security. */
async function ownersAndAdmins(deps: HousekeepingDeps, organizationId: string): Promise<string[]> {
  const rows = await deps.db
    .select({ email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, organizationId), inArray(member.role, ['owner', 'admin'])))
  return [...new Set(rows.map((row) => row.email))]
}

/** When the organization's last housekeeping that finished started, or null if none has. */
async function lastHousekeeping(scope: Scope): Promise<Date | null> {
  const [last] = await scope.run((db) =>
    db
      .select({ startedAt: syncRuns.startedAt })
      .from(syncRuns)
      .where(and(eq(syncRuns.organizationId, scope.organizationId), eq(syncRuns.source, HOUSEKEEPING), eq(syncRuns.status, 'ok')))
      .orderBy(desc(syncRuns.startedAt))
      .limit(1),
  )
  return last?.startedAt ?? null
}

/**
 * Runs one organization's housekeeping if a day has passed since the last one finished. As with
 * the scheduled sync, the time is read from `sync_runs`, so a restart neither skips a day nor
 * runs one twice. A run that could not take the organization's lock, because a sync held it, is
 * recorded as an error and does not count, so the next check tries again.
 */
export async function housekeepIfDue(
  deps: HousekeepingDeps,
  options: { organizationId: string; now?: Date },
): Promise<'ran' | 'not-due'> {
  const now = options.now ?? new Date()
  const scope = scopeFor(deps.db, options.organizationId)
  if (!isDue(await lastHousekeeping(scope), now, HOUSEKEEPING_EVERY_MS)) return 'not-due'

  await recordRun(scope, { source: HOUSEKEEPING }, async () => {
    const outcome = await withOrganizationLock(deps.sql, options.organizationId, () => housekeep(deps, options.organizationId, now))
    if (!outcome.locked) throw new Error('A sync was running; trying again shortly.')
    const { checked, lost, deleted, sent } = outcome.result
    deps.log.info(`housekeeping: checked ${checked} accounts, ${lost} lost access, deleted ${deleted} YouTube channels, sent ${sent} notices`)
    // Nothing is written that a person reads as rows; this row marks that the day's run happened.
    return { rowsWritten: 0 }
  })
  return 'ran'
}

/**
 * Walks every organization and runs the housekeeping of each one that is due, one after the
 * other. One organization's failure is logged and never stops the next.
 */
export async function housekeepDueOrganizations(deps: HousekeepingDeps, options: { now?: Date } = {}) {
  // The list of organizations is not organization data: it has no row-level security.
  const all = await deps.db.select({ id: organization.id }).from(organization).orderBy(asc(organization.createdAt))
  let ran = 0
  let failed = 0
  for (const { id } of all) {
    try {
      if ((await housekeepIfDue(deps, { organizationId: id, now: options.now })) === 'ran') ran++
    } catch (err) {
      // Deleted since the list was read: its run could not be recorded, and nothing is lost.
      if (!(await organizationExists(deps.db, id).catch(() => true))) continue
      failed++
      deps.log.error(`housekeeping of an organization failed:${err instanceof Error ? err.message : String(err)}`)
      reportError(err, { sync: HOUSEKEEPING })
    }
  }
  return { ran, failed }
}

/**
 * Runs the housekeeping from inside the API, checking every few minutes for organizations whose
 * last run is a day old. It runs whether or not scheduled syncs are on (SYNC_EVERY_HOURS=0): the
 * deletion deadline of a lost YouTube channel does not wait for syncs. Returns a function that
 * stops it.
 */
export function startHousekeeping(deps: HousekeepingDeps): () => void {
  let busy = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const check = async () => {
    if (busy) return
    busy = true
    try {
      await housekeepDueOrganizations(deps)
    } catch (err) {
      deps.log.error(`housekeeping failed: ${err instanceof Error ? err.message : String(err)}`)
      reportError(err, { sync: HOUSEKEEPING })
    } finally {
      busy = false
      timer = setTimeout(check, CHECK_EVERY_MS)
      timer.unref()
    }
  }

  timer = setTimeout(check, FIRST_CHECK_MS)
  timer.unref()
  deps.log.info(
    `housekeeping on: every account checked daily${deps.outbox ? '' : ', no notices (no mail server)'}; ` +
      `a YouTube channel's data goes ${DELETE_AFTER_DAYS} days after its access is lost`,
  )
  return () => clearTimeout(timer)
}
