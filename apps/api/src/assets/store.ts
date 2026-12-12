import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Scope } from '../organizations/scope.js'
import { sameConnection } from '../organizations/joins.js'
import { apps, assets, connections, type App, type Asset, type Connection } from '../db/schema.js'
import { moveAccountNumbers } from '../metrics/move.js'
import { ConnectInputError } from '../services/errors.js'
import { pickAppColor } from './colors.js'
import { ASSET_KINDS, PORTFOLIO, type AssetKind } from './kinds.js'

const CHUNK = 500

export interface AssetInput {
  kind: AssetKind
  externalId: string
  name: string
  connectionId: string | null
  details?: Record<string, unknown> | null
}

type Details = Record<string, unknown>
const detailsOf = (asset: Pick<Asset, 'details'>): Details =>
  asset.details && typeof asset.details === 'object' ? (asset.details as Details) : {}
const detail = (asset: Pick<Asset, 'details'>, key: string): string | null => {
  const value = detailsOf(asset)[key]
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Saves what an account found. A known asset gets its name, account and details refreshed;
 * which app it belongs to, and whether it is ignored, stay as they are.
 */
export async function upsertAssets(scope: Scope, inputs: AssetInput[]): Promise<Asset[]> {
  const { organizationId } = scope
  const saved: Asset[] = []
  if (inputs.length === 0) return saved
  await scope.run(async (db) => {
    for (let i = 0; i < inputs.length; i += CHUNK) {
      const rows = await db
        .insert(assets)
        .values(inputs.slice(i, i + CHUNK).map((input) => ({ ...input, organizationId, details: input.details ?? null })))
        .onConflictDoUpdate({
          target: [assets.organizationId, assets.kind, assets.externalId],
          set: {
            name: sql`excluded.name`,
            connectionId: sql`excluded.connection_id`,
            details: sql`coalesce(excluded.details, ${assets.details})`,
            updatedAt: sql`now()`,
          },
        })
        .returning()
      saved.push(...rows)
    }
  })
  return saved
}

/** The assets of a kind that belong to an app (any app when `appId` is left out), with their account. */
export async function linkedAssets(
  scope: Scope,
  kind: AssetKind,
  appId?: string,
): Promise<{ asset: Asset; connection: Connection | null }[]> {
  const { organizationId } = scope
  return scope.run((db) =>
    db
      .select({ asset: assets, connection: connections })
      .from(assets)
      .leftJoin(connections, sameConnection)
      .where(and(eq(assets.organizationId, organizationId), eq(assets.kind, kind), appId === undefined ? isNotNull(assets.appId) : eq(assets.appId, appId))),
  )
}

/** Makes an app, with a colour of its own, and returns its id. Two apps may have the same name. */
export async function createApp(scope: Scope, name: string): Promise<string> {
  const trimmed = name.trim()
  if (!trimmed) throw new ConnectInputError('Give the app a name.')
  const { organizationId } = scope
  return scope.run(async (db) => {
    const others = await db.select({ color: apps.color }).from(apps).where(eq(apps.organizationId, organizationId))
    const color = pickAppColor(others.map((app) => app.color))
    const [made] = await db.insert(apps).values({ organizationId, name: trimmed, color }).returning({ id: apps.id })
    return made!.id
  })
}

/** The organization's portfolio app, made the first time something is given to it. */
export async function portfolioApp(scope: Scope): Promise<string> {
  const { organizationId } = scope
  return scope.run(async (db) => {
    const find = () =>
      db
        .select({ id: apps.id })
        .from(apps)
        .where(and(eq(apps.organizationId, organizationId), eq(apps.kind, 'portfolio')))
        .limit(1)
    const [found] = await find()
    if (found) return found.id
    // At most one per organization (a partial unique index), so a second request at the same
    // moment inserts nothing and reads the first one's.
    await db.insert(apps).values({ organizationId, name: 'Shared accounts', kind: 'portfolio' }).onConflictDoNothing()
    const [made] = await find()
    return made!.id
  })
}

/** The organization's app with this id, or undefined. */
async function appIn(scope: Scope, appId: string) {
  const [app] = await scope.run((db) =>
    db
      .select({ id: apps.id, kind: apps.kind })
      .from(apps)
      .where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, appId)))
      .limit(1),
  )
  return app
}

/**
 * Gives an asset to an app, to a new app made for it (`'new'`), to the portfolio, or to none
 * (`null`). An app holds one iOS app, one Android app and one RevenueCat project, so giving it
 * another of those takes the old one off. Linking can make other links obvious (an Instagram
 * account whose Page just got its app), so those follow.
 */
export async function assignAsset(
  scope: Scope,
  input: { assetId: string; appId: string | null },
): Promise<{ asset: Asset; appId: string | null }> {
  // One unit of work: the checks, the move and the links that follow from it.
  return scope.run(async (db) => {
    const { organizationId } = scope
    const [asset] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.organizationId, organizationId), eq(assets.id, input.assetId)))
      .limit(1)
    if (!asset) throw new ConnectInputError('That account or app is no longer connected. Reload the page.')
    const kind = ASSET_KINDS[asset.kind as AssetKind]
    if (!kind) throw new ConnectInputError('Unknown kind of asset.')

    let appId = input.appId
    if (appId === 'new') {
      if (kind.social) throw new ConnectInputError('Pick the app this account promotes, or the portfolio.')
      appId = await createApp(scope, detail(asset, 'title') ?? asset.name)
    } else if (appId === PORTFOLIO) {
      if (!kind.social) throw new ConnectInputError(`A ${kind.label} belongs to one app, not to the portfolio.`)
      appId = await portfolioApp(scope)
    } else if (appId !== null) {
      const app = await appIn(scope, appId)
      if (!app) throw new ConnectInputError('That app no longer exists. Reload the page.')
      if (app.kind === 'portfolio' && !kind.social) {
        throw new ConnectInputError(`A ${kind.label} belongs to one app, not to the portfolio.`)
      }
    }

    if (appId !== null && kind.slot === 'one') {
      await db
        .update(assets)
        .set({ appId: null, updatedAt: new Date() })
        .where(and(eq(assets.organizationId, organizationId), eq(assets.kind, asset.kind), eq(assets.appId, appId)))
    }
    await db
      .update(assets)
      .set({ appId, ignored: false, decided: true, updatedAt: new Date() })
      .where(and(eq(assets.organizationId, organizationId), eq(assets.id, asset.id)))
    if (appId !== null) {
      await moveAccountNumbers(scope, asset, appId)
      await autoLink(scope)
    }
    return { asset, appId }
  })
}

/**
 * Several decisions at once, as one unit of work: each asset given to an app or to a new one,
 * and others ignored. Used right after connecting an account, to pick its apps in one go.
 * Returns the assets that now belong to an app, so their history can be fetched in one sync.
 */
export async function decideAssets(
  scope: Scope,
  input: { assign: { assetId: string; appId: string }[]; ignore: string[] },
): Promise<{ linked: Asset[]; ignored: number }> {
  return scope.run(async () => {
    const linked: Asset[] = []
    for (const decision of input.assign) {
      const { asset, appId } = await assignAsset(scope, decision)
      if (appId !== null) linked.push(asset)
    }
    const ignored = input.ignore.length > 0 ? await setIgnored(scope, input.ignore, true) : 0
    return { linked, ignored }
  })
}

/**
 * Marks untracked assets as seen, so they are no longer reported as new. Not a decision: they
 * stay pickable, and automatic linking may still place them.
 */
export async function markSeen(scope: Scope, assetIds: string[]): Promise<number> {
  if (assetIds.length === 0) return 0
  const updated = await scope.run((db) =>
    db
      .update(assets)
      .set({ ignored: true })
      .where(and(eq(assets.organizationId, scope.organizationId), inArray(assets.id, assetIds), isNull(assets.appId)))
      .returning({ id: assets.id }),
  )
  return updated.length
}

/** Marks assets as not needing a decision, or brings them back. Ignoring also unlinks them. */
export async function setIgnored(scope: Scope, assetIds: string[], ignored: boolean) {
  const updated = await scope.run((db) =>
    db
      .update(assets)
      .set({ ignored, decided: true, ...(ignored ? { appId: null } : {}), updatedAt: new Date() })
      .where(and(eq(assets.organizationId, scope.organizationId), inArray(assets.id, assetIds)))
      .returning({ id: assets.id }),
  )
  if (updated.length === 0) throw new ConnectInputError('That asset is no longer there. Reload the page.')
  return updated.length
}

/** Renames an app. Its id, and so its address, stays the same. */
export async function renameApp(scope: Scope, appId: string, name: string) {
  return scope.run(async (db) => {
    if ((await appIn(scope, appId))?.kind === 'portfolio') throw new ConnectInputError('Shared accounts keep their name.')
    const renamed = await db
      .update(apps)
      .set({ name })
      .where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, appId)))
      .returning({ name: apps.name })
    if (renamed.length === 0) throw new ConnectInputError('That app no longer exists. Reload the page.')
    return renamed[0]!.name
  })
}

/**
 * Removes an app the person no longer wants to track. Its numbers and posts go with it; what fed
 * it (store apps, projects, social accounts) stays, without an app, on the Apps page.
 */
export async function removeApp(scope: Scope, appId: string) {
  return scope.run(async (db) => {
    if ((await appIn(scope, appId))?.kind === 'portfolio') throw new ConnectInputError('Shared accounts cannot be removed.')
    // Its assets stay, without an app (the foreign key sets their app_id to null).
    const removed = await db
      .delete(apps)
      .where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, appId)))
      .returning({ name: apps.name })
    if (removed.length === 0) throw new ConnectInputError('That app no longer exists. Reload the page.')
    return removed[0]!.name
  })
}

/**
 * Links what exact evidence settles, and nothing else:
 * - an Android package equal to an app's iOS bundle id;
 * - a store app named in an app's RevenueCat project, and the other way round;
 * - an Instagram account linked to a Page that already has its app.
 * Only unlinked assets move, and only into a free slot; an asset a person has placed, taken off
 * an app or chosen not to track stays where they left it. Having merely been seen does not count.
 */
export async function autoLink(scope: Scope): Promise<number> {
  const { organizationId } = scope
  return scope.run(async (db) => {
    let linked = 0
    for (let pass = 0; pass < 3; pass++) {
      const all = await db.select().from(assets).where(eq(assets.organizationId, organizationId))
      const linkedOf = (kind: AssetKind) => all.filter((a) => a.kind === kind && a.appId !== null)
      const hasSlot = (appId: string, kind: AssetKind) => all.some((a) => a.kind === kind && a.appId === appId)
      const moves: { asset: Asset; appId: string }[] = []

      for (const asset of all) {
        if (asset.appId !== null || asset.decided) continue
        const candidates: (string | null)[] = []
        if (asset.kind === 'android_app') {
          candidates.push(
            linkedOf('ios_app').find((ios) => detail(ios, 'bundleId') === asset.externalId)?.appId ?? null,
            linkedOf('revenuecat_project').find((rc) => detail(rc, 'androidPackage') === asset.externalId)?.appId ?? null,
          )
        } else if (asset.kind === 'ios_app') {
          const bundleId = detail(asset, 'bundleId')
          if (bundleId) {
            candidates.push(
              linkedOf('revenuecat_project').find((rc) => detail(rc, 'bundleId') === bundleId)?.appId ?? null,
              linkedOf('android_app').find((android) => android.externalId === bundleId)?.appId ?? null,
            )
          }
        } else if (asset.kind === 'revenuecat_project') {
          const bundleId = detail(asset, 'bundleId')
          const androidPackage = detail(asset, 'androidPackage')
          candidates.push(
            bundleId ? (linkedOf('ios_app').find((ios) => detail(ios, 'bundleId') === bundleId)?.appId ?? null) : null,
            androidPackage
              ? (linkedOf('android_app').find((android) => android.externalId === androidPackage)?.appId ?? null)
              : null,
          )
        } else if (asset.kind === 'instagram_account') {
          const pageId = detail(asset, 'pageId')
          if (pageId) candidates.push(linkedOf('facebook_page').find((page) => page.externalId === pageId)?.appId ?? null)
        }

        const appId = candidates.find((candidate): candidate is string => candidate !== null)
        if (!appId) continue
        const kind = ASSET_KINDS[asset.kind as AssetKind]
        if (kind?.slot === 'one' && (hasSlot(appId, asset.kind as AssetKind) || moves.some((m) => m.appId === appId && m.asset.kind === asset.kind))) {
          continue
        }
        moves.push({ asset, appId })
      }

      if (moves.length === 0) break
      for (const move of moves) {
        await db
          .update(assets)
          .set({ appId: move.appId, updatedAt: new Date() })
          .where(and(eq(assets.organizationId, organizationId), eq(assets.id, move.asset.id)))
        await moveAccountNumbers(scope, move.asset, move.appId)
      }
      linked += moves.length
    }
    return linked
  })
}

const STOP_WORDS = new Set(['app', 'the', 'for', 'and', 'with', 'your', 'official', 'page'])
const tokens = (text: string) =>
  text
    .toLowerCase()
    .replace(/^@/, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token))
const squashed = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The app an unlinked asset most likely belongs to, judged by name, or null. A suggestion only:
 * "TinyKicks Baby Kick Tracker" → TinyKicks, "@getzenfit" → "Chair Yoga For Seniors: ZenFit".
 */
export function suggestApp(asset: Pick<Asset, 'name' | 'details'>, candidates: Pick<App, 'id' | 'name'>[]): string | null {
  const assetName = detail(asset as Asset, 'title') ?? asset.name
  const assetTokens = tokens(assetName)
  const assetSquashed = squashed(assetName)
  let best: { id: string; score: number } | null = null

  for (const app of candidates) {
    const appTokens = tokens(app.name)
    const appSquashed = squashed(app.name)
    if (appTokens.length === 0) continue
    let score = 0
    // The whole app name inside the asset name, or the other way round.
    if (appSquashed.length >= 4 && (assetSquashed.includes(appSquashed) || appSquashed.includes(assetSquashed))) score = 1
    // Shared words; a handle counts a word it contains ("getzenfit" has "zenfit").
    const shared = appTokens.filter(
      (token) => assetTokens.includes(token) || (token.length >= 4 && assetSquashed.includes(token)),
    ).length
    score = Math.max(score, shared / Math.min(appTokens.length, Math.max(assetTokens.length, 1)))
    if (score >= 0.5 && (!best || score > best.score)) best = { id: app.id, score }
  }
  return best?.id ?? null
}

/** Unlinks and removes demo assets: they have no account behind them. */
export async function deleteAssetsOf(scope: Scope, appIds: string[]) {
  if (appIds.length === 0) return
  await scope.run((db) =>
    db
      .delete(assets)
      .where(and(eq(assets.organizationId, scope.organizationId), inArray(assets.appId, appIds), sql`${assets.connectionId} is null`)),
  )
}
