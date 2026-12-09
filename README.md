# AppHQ

A self-hosted dashboard for indie developers who run several mobile apps. It shows each app's
whole funnel in one place, from social post to store download to revenue, and collects reviews
from both stores into one inbox.

- **Portfolio overview:** every app with its social views, downloads, trials and revenue, each
  compared with the previous period.
- **Per-app page:** a funnel (views → downloads → trials → paid), a flow chart of where downloads
  went, daily charts, and the posts that drove the most downloads afterwards.
- **Social, Store, Monetisation and SEO pages:** one part of the funnel across all apps.
- **Reviews:** App Store and Google Play reviews in one inbox, answered from the dashboard, with
  trends over time and an alert when a wave of reviews looks like an attack. Optional AI
  translates reviews and drafts replies.
- **Monthly recap:** the month as shareable image cards, to post on X or LinkedIn.
- **Privacy mode:** blurs app names, icons and handles so you can record or share your screen.

It reads from **App Store Connect, Google Play, RevenueCat, TikTok, Instagram, Facebook Pages,
YouTube and Google Search Console** using your own API keys and developer apps. There is no
third-party service in between. Credentials are encrypted before they are stored, and the
dashboard is protected by a single password. Optionally, people can sign in with Google or GitHub,
or sign up with an email address; once you approve them, their account opens the dashboard in
their own organization, you can invite people to yours, and you can turn the password off (see
[Accounts and access requests](#accounts-and-access-requests-optional)).

## How it works

```
Browser ──▶ web (TanStack Start)  ──internal token──▶  api (Fastify + tRPC)  ──▶ PostgreSQL
            login, dashboard UI,                       connectors, scheduled
            server functions,                          syncs, migrations,
            /api/auth forwarding                       accounts (Better Auth)
```

| Folder | What it is |
|---|---|
| `apps/api` | Fastify + tRPC + Drizzle. The only part that touches Postgres. Runs the data syncs on a schedule and applies migrations when it boots. Also includes a small CLI. |
| `apps/web` | TanStack Start dashboard (React, Vite, shadcn/ui). Its server functions call the API with a shared secret, so the browser never talks to the API directly. It also forwards account sign-ins to the API, so their cookie stays on the dashboard's own domain. |

The two apps are independent npm packages. Each one installs, builds and deploys on its own.
Both need **Node 22.13 or newer**.

## Run it locally

You need Node and Docker (only for the local Postgres).

**1. Start Postgres**

```bash
docker compose up -d
```

**2. Create the env files**

```bash
cp apps/api/.env.example apps/api/.env
```

```bash
cp apps/web/.env.example apps/web/.env
```

Fill in the blanks. Generate each secret with `openssl rand -hex 32`:

| File | Variable | Value |
|---|---|---|
| both | `INTERNAL_API_TOKEN` | The same random value in both files |
| `apps/api/.env` | `ENCRYPTION_KEY` | Random, 64 hex characters. Encrypts stored credentials. |
| `apps/web/.env` | `SESSION_SECRET` | Random, 32+ characters |
| `apps/web/.env` | `DASHBOARD_PASSWORD` | The password you will sign in with, 12+ characters. Optional once accounts are on; see [Turning the dashboard password off](#turning-the-dashboard-password-off) |

**3. Start the API** (it creates the tables on first boot)

```bash
cd apps/api && npm install && npm run dev
```

**4. (Optional) Load demo data**, four made-up apps with months of numbers:

```bash
cd apps/api && npm run cli -- seed
```

**5. Start the dashboard**

```bash
cd apps/web && npm install && npm run dev
```

Open http://127.0.0.1:3000/login and sign in with `DASHBOARD_PASSWORD`.

Signed-out visitors go to `/login`; the dashboard is always behind sign-in. The landing page,
waitlist and privacy policy and terms of the hosted AppHQ at apphq.io are in this repository too,
but they stay off unless `APPHQ_HOSTED=true`; see [Legal pages](#legal-pages).

## Deploy to Cloudways Velocity

[Cloudways Velocity](https://unified.cloudways.com/signup?id=2228590&data1=notjustdev&data2=sponsorship) runs always-on Node.js apps
deployed from GitHub, which suits AppHQ: the API keeps running between requests, so it can sync
your data on a schedule. Both apps and the database fit on one Starter server.

You will create **two Velocity applications from the same repository**: `api` (with
PostgreSQL attached) and `web`.

### 1. Fork the repository

Fork this repository to your GitHub account. Velocity
deploys from GitHub and redeploys on every push to the branch you choose.

### 2. Create a Velocity server

1. [Create a Cloudways account](https://unified.cloudways.com/signup?id=2228590&data1=notjustdev&data2=sponsorship) (or sign in) and create a **Velocity** server. The
   **Starter** plan is enough.
2. Pick the region closest to you and a storage size (25 GB is plenty).
3. Connect your GitHub account to Cloudways when it asks, and give the Cloudways GitHub app
   access to your fork.

### 3. Create the `api` application

Add an application on the server with these launch settings:

| Setting | Value |
|---|---|
| Repository and branch | Your fork, `main` |
| Framework preset | **Other** |
| Node version | 22 or 24 |
| Root directory | `apps/api` |
| Install command | `npm install` |
| Build command | `npm run build` |
| Start command | `npm run start` |

> Use the **Other** preset, not Fastify. The Fastify preset has no build step, so the
> TypeScript API would never be compiled.

### 4. Attach PostgreSQL to `api`

Open the `api` application's **Access Details** and install **PostgreSQL**. Velocity then
injects `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and `PGPASSWORD` into the app, and the API
connects with them. You don't set `DATABASE_URL` on Velocity. The API creates its tables on the
next deploy.

### 5. Set the `api` environment variables

Generate two secrets on your machine (run it twice):

```bash
openssl rand -hex 32
```

Add them on the `api` application. Turn on **Sensitive** for the secrets, because Velocity
never shows a sensitive value again, so keep a copy somewhere safe.

| Variable | Value |
|---|---|
| `INTERNAL_API_TOKEN` | The first generated value |
| `ENCRYPTION_KEY` | The second generated value. If you lose or change it, every connected source has to be connected again. |
| `SYNC_EVERY_HOURS` | Optional. Hours between automatic syncs, default `3` |
| `ALLOW_DASHBOARD_PASSWORD` | Optional, `true` (the default) or `false`. Whether the API accepts the web app's dashboard password. Set it to `false` only when you sign in with an account instead; see [Turning the dashboard password off](#turning-the-dashboard-password-off) |
| `SENTRY_DSN` | Optional. Turns on error reporting; see [Error reporting](#error-reporting-optional). Leave it unset and nothing is sent anywhere |
| `SENTRY_ENVIRONMENT` | Optional. The environment errors are filed under, default `NODE_ENV` |

Add the variables for TikTok, Meta and YouTube later, when you set those sources up (see
[Connecting your data](#connecting-your-data)).

**Leave `NODE_ENV` unset.** When it is `production`, npm skips dev dependencies, and both builds
need them (TypeScript, Vite).

Deploy (or redeploy) the app. When it is live, open `https://<api address>/health` in your
browser. You should see `{"ok":true,"db":"up"}`.

### 6. Create the `web` application

Add a second application on the same server, from the same repository:

| Setting | Value |
|---|---|
| Repository and branch | Your fork, `main` |
| Framework preset | **TanStack SSR** |
| Node version | 22 or 24 |
| Root directory | `apps/web` |
| Install command | `npm install` |
| Build command | `npm run build` |
| Start command | `npm run start` |

### 7. Set the `web` environment variables

| Variable | Value |
|---|---|
| `API_URL` | The `api` application's public address, e.g. `https://nodejs-…cloudwaysnodeapps.com` (no trailing slash) |
| `INTERNAL_API_TOKEN` | The **same** value as on `api` |
| `SESSION_SECRET` | A new `openssl rand -hex 32` value |
| `DASHBOARD_PASSWORD` | The password you will sign in with, 12+ characters. Changing it signs out everyone who signed in with the old one. Optional once accounts are on: unset, the password is off |
| `PUBLIC_URL` | Optional. The dashboard's own address, if the sign-in redirect addresses on the Integrations pages come out wrong (for example behind a custom domain) |
| `PRIVACY_URL`, `TERMS_URL` | Optional. Your own privacy policy and terms, as full addresses; see [Legal pages](#legal-pages) |
| `POSTHOG_KEY` | Optional. A PostHog project API key turns on cookieless usage analytics, sent through the app's own `/ingest` path. Leave it unset and nothing is sent anywhere |
| `POSTHOG_HOST` | Optional. Defaults to PostHog's US cloud, `https://us.i.posthog.com`. For the EU cloud, `https://eu.i.posthog.com` |
| `SENTRY_DSN` | Optional. Turns on error reporting from the browser and the **Send feedback** form; see [Error reporting](#error-reporting-optional). It can be the same DSN as the API's, or one from a separate project |
| `SENTRY_ENVIRONMENT` | Optional. The environment errors are filed under, default `NODE_ENV`. Set it to `production`, since `NODE_ENV` is left unset here |
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | Optional. Upload source maps at build time, so dashboard errors show your source instead of minified code; see [Error reporting](#error-reporting-optional) |

Deploy the app, then open `https://<web address>/health`. It reports whether the dashboard is
fully configured and whether it can reach the API, so you can check the setup without
signing in.

### 8. Sign in

Open `https://<web address>/login` and sign in with `DASHBOARD_PASSWORD`. Then go to
**Settings → Integrations** to connect your first service.

To look around with demo data first, send this request (with your internal token) to the API.
It loads four made-up apps, marked as demo apps:

```bash
curl -X POST https://<api address>/trpc/demo.seed \
  -H "Authorization: Bearer <INTERNAL_API_TOKEN>" \
  -H "x-apphq-access: dashboard" \
  -H "Content-Type: application/json" -d '{}'
```

Or use **Load demo data** on the empty Overview once you are signed in; it is there only while you
have no apps, and not on the hosted AppHQ. Remove them before you connect real data. The same
request to `demo.clear` (or **Remove demo data**, on the Overview while demo apps are in) deletes
them and nothing else.

The `x-apphq-access` header is how the dashboard server tells the API that someone signed in with
the dashboard password. The API only accepts it alongside the internal token, and only while
`ALLOW_DASHBOARD_PASSWORD` is on. Without it, a dashboard request needs an approved account.

### 9. (Optional) Custom domains

Add a domain to each application in Velocity, for example `app.example.com` for `web` and
`api.example.com` for `api`. Then update `API_URL` on `web`, set `PUBLIC_URL` on `web` to the
new dashboard address, and update the redirect URIs registered with TikTok, Meta and Google. If
accounts are on, also set `PUBLIC_URL` on `api` to the same new dashboard address and update the
sign-in redirect URIs with Google and GitHub.

### Legal pages

If people other than you sign in to your AppHQ, you are responsible for their data and should
publish your own privacy policy, and terms if you want them. Set `PRIVACY_URL` and `TERMS_URL` on
`web` to their addresses: the page footer links to them, and the sign-in and sign-up pages say
that continuing means agreeing to them. Leave them unset and those links aren't shown.

The privacy policy and terms at `/privacy` and `/terms` in this repository are the ones for the
hosted AppHQ at apphq.io and name its operator. They, the landing page at `/` and the waitlist
are on only with `APPHQ_HOSTED=true`, which is meant for apphq.io alone. Without it, `/privacy`
and `/terms` are not found, and signed-out visitors to `/` go to `/login`.

### Good to know

- **A push to your deploy branch redeploys both apps**, whichever folder changed. Each restarts
  for a few seconds.
- **Syncs run inside the API**, every `SYNC_EVERY_HOURS` (`0` turns them off). The
  [daily account check](#when-an-account-loses-access) runs either way.
- **Both apps listen on `PORT`** when it is set, and on 3000 otherwise, over IPv4. Velocity
  assigns the ports, so you can leave `PORT` unset.

### Or let an AI agent deploy it (Cloudways MCP)

The [Cloudways MCP server](https://support.cloudways.com/en/articles/14654372-how-to-use-cloudways-mcp-server-for-ai-based-server-management)
lets an AI agent such as Claude Code, Cursor or Codex create the server and both apps for you,
following the same steps as above.

**1. Connect GitHub in the Cloudways console** and give Cloudways access to your fork. This step
can't be done through the MCP.

**2. Create a Cloudways access token** for the MCP, as the article above describes.

**3. Add the MCP server to your agent.**

**Claude Code** (the `claude` CLI, and the Code tab in the Claude desktop app) connects to it
directly:

```bash
claude mcp add --transport http --header "X-Access-Token: <your-cloudways-access-token>" --header "X-Mcp-Host: claude-code" -s user cloudways https://mcp.cloudways.com/mcp/
```

Check it with `claude mcp list`.

For Claude Desktop's chat, Cursor, VS Code, Gemini CLI, Codex and others, see the
[Cloudways article](https://support.cloudways.com/en/articles/14654372-how-to-use-cloudways-mcp-server-for-ai-based-server-management).

**4. Ask the agent to deploy**, from a session started in your fork so it can read this README:

```text
Deploy this repository to Cloudways Velocity, following "Deploy to Cloudways Velocity" in
README.md. Create a Starter Velocity server, then two applications from my fork's main branch:
"api" (root directory apps/api, the Other framework preset, build command npm run build, start
command npm run start, with PostgreSQL attached) and "web" (root directory apps/web, the
TanStack SSR preset). Set the environment variables the README lists for each app. Do not set
NODE_ENV. List everything you are about to create and wait for my OK before each create call.
When both are deployed, check /health on both apps.
```

Good to know:

- **Check the API's framework preset.** If the API app is created with the Fastify preset, the
  build command is dropped and the TypeScript never compiles. Ask the agent to switch it to
  **Other**.
- **Secrets pass through the agent.** Whatever you ask it to set as an environment variable is in
  its conversation. If you prefer, let the agent create the apps and paste `INTERNAL_API_TOKEN`,
  `ENCRYPTION_KEY`, `SESSION_SECRET` and `DASHBOARD_PASSWORD` into Velocity yourself.
- **The MCP can also delete servers and apps**, and deletion can't be undone. Your token has full
  access to the account, so keep it private and review what the agent proposes before you approve it.

## Accounts and access requests (optional)

If you want to sign in with your own account, or let other people ask for access, turn on
accounts: the sign-in page (`/login`) then offers **Continue with Google** and **Continue with
GitHub** above the dashboard password, and people who sign in that way land on a page where they
can press **Request access**. With a mail server, people can also
[sign up with an email address and a password](#signing-up-with-an-email-address). This is off
unless you set it up, and nothing else changes when it is off.

An account opens the dashboard when both of these hold:

- its address is confirmed: by the provider, or with the code emailed at sign-up,
- it is a member of an organization. Approving it (step 3 below) makes it one of its own; an
  invitation adds it to someone else's (see [Members](#members)); `add-owner` adds it to yours
  (see [Organizations](#organizations)).

It then works in that organization only, and never sees another's data. The dashboard password
keeps working alongside, in the `default` organization, until you turn it off.

**1. Create the sign-in apps.** Use the dashboard's address (the `web` app, not the API), shown
here as `<web address>`; locally it is `http://127.0.0.1:3000`.

- **Google:** use the same Google Cloud project as YouTube, with a second **OAuth client** of type
  **Web application** for sign-in. Add the authorized redirect URI
  `<web address>/api/auth/callback/google`. The two clients share one consent screen, but each
  asks only for its own permissions: signing in asks for name and email, and YouTube's
  permissions are asked for only when someone presses **Connect YouTube**, with whichever Google
  account owns the channel. While the consent screen is in **Testing**, only its test users can
  sign in, so publish it before you open sign-up (Google reviews the YouTube permissions first).
- **GitHub:** in **Settings → Developer settings → OAuth Apps**, create an app with the
  authorization callback URL `<web address>/api/auth/callback/github`.

You can set up just one of them, or neither if people will only
[sign up with an email address](#signing-up-with-an-email-address).

**2. Set the variables on the `api` app** and redeploy. Nothing new is needed on `web`.

| Variable | Value |
|---|---|
| `BETTER_AUTH_SECRET` | A new `openssl rand -hex 32` value. Changing it signs everyone out |
| `PUBLIC_URL` | `<web address>`, with no path: the dashboard's address, not the API's. The same value as `PUBLIC_URL` on `web` |
| `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | From the Google OAuth client |
| `AUTH_GITHUB_CLIENT_ID`, `AUTH_GITHUB_CLIENT_SECRET` | From the GitHub OAuth App |

The API's log says `accounts are on` when it boots, and `/login` shows the sign-in buttons.

**3. See who asked**, in the database (for example with `psql`):

```sql
select email, name, access_status, access_requested_at from "user"
order by access_requested_at desc nulls last;
```

To approve someone: `update "user" set access_status = 'approved' where email = '<their address>';`
The next time they sign in or open the Request access page, the API makes them an organization
of their own (see below), with a generated name and slug, unless they already belong to one, and
they go on to the dashboard, empty and theirs. Someone who only asked gets none.

Only confirmed addresses can sign in, and an address has one way in: someone who signed in with
Google can't later sign in to the same account with GitHub or give it a password, even with the
same address.

Signing in stores no provider tokens. Of a Google or GitHub sign-in, AppHQ keeps only the
provider, the account id there and the granted scope, never the tokens the provider returns.

### Signing up with an email address

With a mail server, `/login` also takes an email address and a password, and links to **Create an
account** (`/sign-up`) and **Forgot password?**. It works next to Google and GitHub, or without
them.

- **Signing up.** The person enters an address and a password, gets a 6-digit code by email and
  enters it. Only then is the account made, so no account exists for an address nobody confirmed,
  and the database does not hold the address until then. The code works for 10 minutes and
  survives a few wrong guesses.
- **Resetting a password.** The person gets a link that works once, for 60 minutes. Choosing a
  new password signs the account out everywhere and emails its owner that the password changed.
- **Passwords** are at least 8 characters and are stored hashed.
- **One way in per address.** Signing up with an address that already has an account emails its
  owner to say so, instead of a code. An account made with Google or GitHub gets no password,
  and an account with a password can't sign in with Google or GitHub.
- **Approval is unchanged.** A new account lands on the Request access page, and opens nothing
  until you approve it (step 3 above) or someone invites its address.
- **Limits.** Signing in, signing up and resetting are limited per visitor, and one address is
  emailed at most 5 times an hour, so the forms can't be used to fill someone's inbox.

Any mail provider with an SMTP server works. Verify your sending domain with it first; it gives
you the SPF and DKIM records to add to your DNS. Then set these on the `api` app, next to
`BETTER_AUTH_SECRET` and `PUBLIC_URL` from step 2 above, and redeploy:

| Variable | Value |
|---|---|
| `SMTP_HOST` | The provider's SMTP server, for example `smtp.example.com` |
| `SMTP_PORT` | Optional. Default `465` |
| `SMTP_TLS` | Optional: `implicit` (TLS from the start, port 465), `starttls` (port 587) or `none`. Default: by the port. `none` is refused for any server but one on the same machine |
| `SMTP_USER`, `SMTP_PASSWORD` | The SMTP login the provider gives you |
| `MAIL_FROM` | The sender, for example `AppHQ <no-reply@apphq.example.com>`, on the domain you verified |
| `MAIL_REPLY_TO` | Optional. Where replies go, when that is not the sender |

With [Resend](https://resend.com), for example: host `smtp.resend.com`, port `465`, user `resend`,
and an API key as the password. Make the key with sending access only, for your domain alone.

The API's log says `signing up with an email address is on` when it boots, and `/login` shows the
form. The emails are plain: text with one code or one link, no images and nothing that tracks
opens. Leave your provider's open and click tracking off too.

**Try it locally** without sending real mail. Start the mail catcher that comes with the compose
file:

```bash
docker compose --profile mail up -d
```

Add this to `apps/api/.env` and restart the API:

```bash
BETTER_AUTH_SECRET=<openssl rand -hex 32>
PUBLIC_URL=http://127.0.0.1:3000
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_TLS=none
MAIL_FROM=AppHQ <no-reply@apphq.example.com>
```

Every message the API sends then shows up at http://127.0.0.1:8025 instead of being delivered.

### Organizations

Every app, account connection, number, post, review and sync run belongs to an **organization**.
The first one, `default`, was made when you upgraded and holds everything you had; the dashboard
password works in it. Approved accounts get their own, empty organization. An account works in an
organization it is a member of: the one it last worked in or joined, or else the one it joined
first. The sidebar shows which, under the AppHQ name. Every member sees and changes the same apps,
numbers and integrations there; only adding and removing people depends on the role (see
[Members](#members)). Nobody can create or switch organizations through the sign-in pages, and the
only way to join one is an invitation.

**Make your own account the owner of `default`**, so it opens your data. Sign in or sign up once
at `/login` first. Then, where you have a shell:

```sh
cd apps/api && npm run cli -- add-owner --email <your address>
```

It also removes the empty organization made for your account on approval, if there is one. Your
account then opens `default` without being approved. On a host without a shell (such as
Velocity), run this SQL instead:

```sql
insert into member (organization_id, user_id, role)
select o.id, u.id, 'owner' from organization o, "user" u
where o.slug = 'default' and u.email = '<your address>'
on conflict (organization_id, user_id) do update set role = 'owner';

-- Only if you were approved before running the statement above: removes the empty organization
-- made for your account. It fails, and changes nothing, if that organization holds any data.
delete from organization o using "user" u
where u.email = '<your address>'
  and o.slug = 'org-' || left(encode(sha256(u.id::text::bytea), 'hex'), 12)
  and not exists (select 1 from member m where m.organization_id = o.id and m.user_id <> u.id);
```

### Members

Owners and admins invite people to their organization from **Settings → Members**: an email
address and a role. The person signs in or signs up with that address, confirmed, and joins on the
spot, without being approved; they then work in that organization. With a
[mail server](#signing-up-with-an-email-address), the address gets an email with a link to
`/login`; the email names neither the organization nor who sent it. Without one, nothing is sent,
so tell them yourself. An invitation works for 7 days; inviting the address again replaces it.

| Role | Can |
|---|---|
| Owner | Everything, including inviting, removing and changing the role of other owners |
| Admin | Invite, remove and change the role of anyone but an owner, and cancel invitations |
| Member | Use the dashboard, and see who else belongs |

An organization keeps at least one owner, and nobody removes themselves. Someone removed can no
longer open that organization's dashboard, at once; an account that was also approved keeps its
own organization. Members and invitations are kept by Better Auth's organization plugin, and its
rules decide who may do what; none of its own endpoints can be reached from a browser.

Signed in with the dashboard password, the page lists the members but can't change them: the
password is nobody's account. With accounts off, it says how to turn them on. Someone who belongs
to several organizations works in the one they joined last; there is no switcher yet.

### Deleting an organization or an account

- **An organization.** An owner signed in with their account can delete it at the end of
  **Settings → Members**, after typing its name. AppHQ asks each provider to revoke its access
  (as [Disconnect](#disconnecting-an-account) does), then deletes everything the organization
  holds at once: connected accounts and their credentials, numbers, posts, reviews, sync history,
  apps, memberships and invitations. Its other members lose access. The dashboard password can't
  do this, and `default`, the organization the password opens, can't be deleted in the app at all:
  whoever runs the server deletes its data in the database.
- **An account.** Anyone signed in can delete their own account in **Settings → Account**, or from
  the Request access page, after typing their address. It deletes the user, their sign-in methods,
  sessions, pending codes and reset links, invitations to that address and the ones they sent,
  and their waitlist entry. An organization they alone belong to is deleted with them, as above.
  The only owner of an organization with other members must first make someone else an owner or
  delete it; from any other organization they just leave.

Nothing on the platforms themselves is deleted. When a provider doesn't confirm the revocation,
the dashboard says where to remove AppHQ's access by hand.

### Turning the dashboard password off

Once your account opens your data, you can switch the password off. There are two switches, so a
password left behind by mistake still opens nothing:

| Where | Variable | Off |
|---|---|---|
| `web` | `DASHBOARD_PASSWORD` | Unset (or empty): `/login` shows no password field, and signing in with a password is refused before anything is compared |
| `api` | `ALLOW_DASHBOARD_PASSWORD` | `false`: the API refuses the web app's password sessions, even if `DASHBOARD_PASSWORD` is still set there. Default `true`, so existing installs keep working |

Do it in this order, so you never lock yourself out:

1. **Make your account an owner of `default`**, as above.
2. **Sign out, sign in with your account, and check.** You should land on the dashboard
   and see your apps.
3. **Set `ALLOW_DASHBOARD_PASSWORD=false` on `api`** and redeploy it. Check again that your
   account still opens the dashboard. Password sessions stop working now.
4. **Unset `DASHBOARD_PASSWORD` on `web`** and redeploy it. The password field disappears.

To turn it back on, set both again. Changing `DASHBOARD_PASSWORD` (or `SESSION_SECRET`) signs
out every password session at once.

With neither the password nor accounts set up, nobody can open the dashboard; the API says so in
its log when it starts.

### Row-level security

Under the code's own filters, Postgres keeps each organization's rows apart too. Every table
with an `organization_id` has a row-level security policy, and the API reads and writes them only
in short transactions that name one organization: a query sees and changes that organization's
rows and nothing else, and one that names none sees nothing. A write can't point at another
organization's app, account or post either.

When the API starts it checks this holds, and refuses to start, saying why, when it doesn't. The
database login needs one of these:

- **It may create roles** (a superuser, or `CREATEROLE`, as with the local Docker database). The
  API then makes a role `apphq_tenant` that can't log in or bypass row-level security, and runs
  every request and sync as it.
- **It owns the tables and is neither a superuser nor has `BYPASSRLS`**, as is usual on managed
  hosts. Requests then run as the login itself, which the policies hold too.

To use the separate role on a host where the login can't create it, have someone who can run
this once, then restart the API:

```sql
create role apphq_tenant nologin;
grant apphq_tenant to <the api's database user>;
```

## Error reporting (optional)

Both apps can report errors to [Sentry](https://sentry.io), or to anything that accepts Sentry's
protocol, such as [GlitchTip](https://glitchtip.com) or a self-hosted Sentry. It is off unless
`SENTRY_DSN` is set, on the `api` application, the `web` application, or both. The setting is
read when the app starts, so turning it on needs a restart but no rebuild.

- **The API** reports server errors from its routes, failed syncs (tagged with the source), and
  crashes.
- **The dashboard** reports errors in the browser, including the ones that show the "could not
  load" page.

Only an error's message and stack trace are sent, with the route, source or page address it came
from. Query strings, fragments, request and response bodies, headers, cookies, local variables,
console output and user details are left out, because they can hold OAuth tokens, API keys and
your numbers. There is no performance tracing and no session replay.

Browser extensions that block ads may block reports sent straight to sentry.io.

### Feedback from the dashboard

With `SENTRY_DSN` set on the `web` application, the top bar of each dashboard page also has
**Feedback**. It opens Sentry's feedback form, and what people write arrives under **User
Feedback** in the same Sentry project. Without the DSN there is no button and nothing is sent.
The landing, sign-in and legal pages never show it.

A message is sent with the page address (without its query string or fragment) and the email
of the account the person signed in with, so the form doesn't ask for it. Signed in with the
dashboard password there is no account, so the form asks, and the email is sent only if they
type one. A screenshot goes along only if they add one with **Add a
screenshot**. While privacy mode is on, that button is gone, and the message is sent without
breadcrumbs (the recent clicks and page loads before it) and tagged `privacy_mode: on`, so no app
or account name goes along with it.

### Readable stack traces from the dashboard

The dashboard's production build is minified, so its errors arrive as one-letter names and huge
column numbers unless Sentry has the build's source maps. To upload them, set these variables on
the `web` application, where the build runs:

| Variable | Value |
|---|---|
| `SENTRY_AUTH_TOKEN` | An organization auth token, from **Settings > Developer Settings > Organization Tokens** in Sentry. Mark it **Sensitive** |
| `SENTRY_ORG` | Your organization's slug |
| `SENTRY_PROJECT` | The slug of the project the dashboard's `SENTRY_DSN` belongs to |
| `SENTRY_URL` | Only for a self-hosted Sentry: its address |

With the token set, `npm run build` makes hidden source maps, uploads them, and leaves them out of
the build, so they are never served. A failed upload only prints a warning; the build and the
deploy go on. Without the token the build makes no source maps and sends nothing. The API needs
none of this: its build is plain JavaScript, and its stack traces are readable as they are.

## Connecting your data

Sign in and open **Settings → Integrations**. It lists every service with its state. Each service's
page has the steps to get a key and a form to paste it into. Key files (App Store Connect's `.p8`,
Google Play's JSON) can be dropped onto the form; they are read in the browser.

What an integration finds (iOS and Android apps, RevenueCat projects, Pages, Instagram, TikTok
and YouTube accounts, websites) waits in **Settings → Apps** under "Needs a decision", and
Overview says how many are waiting. Nothing becomes an app on its own. You can:

- **Add** an app you want to track (one click for a store app).
- **Link** something to an existing app, or to **Shared accounts** for a social account that
  promotes several apps.
- **Ignore** what you don't want, one by one or all at once.

Once an app exists, data that clearly belongs to it joins automatically, like an Android package
equal to its iOS bundle id. Linking something fetches its history. To add an app by name (one
only on Android, say), use **Add app** in Settings → Apps.

### App Store Connect (downloads, store page views, reviews, icons)

1. In App Store Connect, go to **Users and Access → Integrations → App Store Connect API** and
   create a **team** key with two roles: **Sales and Reports** (downloads and store page views)
   and **Customer Support** (reading and answering reviews). Download the `.p8` file (its name
   contains the Key ID) and note the Issuer ID.
2. Find your vendor number in **Payments and Financial Reports**.
3. Enter all of these on the App Store Connect page.

Neither role can change your apps, prices or team. An Admin key works too, but isn't needed.

Store page views and impressions come from Apple's analytics reports, which Apple only generates
once someone asks for them, per app, and only an **Admin** key can ask. The connected key reads
them every day after that. Once your apps are added, the App Store Connect page offers two ways
to start them, neither of which leaves an Admin key with AppHQ:

- **Use an Admin key once.** AppHQ uses it for that one request and doesn't store it.
- **Run a script yourself.** The page gives you a small Node script (Node 18+, no dependencies)
  with your apps filled in, which you run on your own computer with the Admin key file and your
  Issuer ID.

Revoke the Admin key afterwards. The data appears a day or two later, back to January 2024. An
app you add later needs the same step.

A year of daily downloads is fetched for each app you add. Icons come from each app's newest
build, or from the public App Store listing if the key cannot read builds.

Once a day, each app's rating (every rating, with or without a review) is read from the public
App Store listing, in the US and in up to 24 more countries your reviews come from most. Apple
gives no history, so the rating chart starts on the day you connect.

### Google Play (downloads, store listing visitors, reviews)

1. In Google Cloud, create a **service account** with a JSON key.
2. In Play Console, under **Users and permissions**, invite the service account's email with
   **View app information and download bulk reports** for all apps. Access can take up to a day.
3. In Play Console, go to **Download reports → Statistics** and click **Copy Cloud Storage URI**.
4. On the Google Play page, add the JSON key and the Cloud Storage URI.

Optionally, enable the **Google Play Developer Reporting API** in the service account's project
to get app titles. Google's monthly report files arrive 3 to 7 days late, so the most recent
days fill in later. The daily average rating comes from the same reports.

To answer reviews from the dashboard, also enable the **Google Play Android Developer API** in
the service account's project, and give the service account **Reply to reviews** in Play
Console. Google takes replies of up to 350 characters, to reviews it lists with an id.

### RevenueCat (revenue, MRR, trials, subscriptions)

Each **v2 secret key** brings one project. Create one in the project's settings, under **API
keys**, with read access to charts and metrics, and to project configuration. Add it on the
RevenueCat page, then pick the app the project feeds, or connect it straight from the app's page
in **Settings → Apps**. About a year of history is fetched once the project feeds an app. Revenue
is in USD.

### TikTok (posts, views, followers)

1. Create an app at [developers.tiktok.com](https://developers.tiktok.com) with **Login Kit for
   web** and the scopes `user.info.basic`, `user.info.profile`, `user.info.stats` and
   `video.list`. A sandbox works for your own accounts: add them as target users.
2. Register the redirect URI shown on AppHQ's TikTok page, exactly as written.
3. Set `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` on the API and redeploy.
4. On the TikTok page, pick the app the account promotes (or Shared accounts) and press
   **Connect TikTok**.

TikTok has no daily view history. Every sync saves each video's lifetime totals, and daily views
are the difference between days, so they begin the day after you connect. Before that, each
video's views sit on the day it was posted, and the charts mark where daily views begin.

TikTok sometimes answers for a video without its view count, or with zero. AppHQ asks for that
video again and, when there is still no count to believe, keeps what it has stored and says so
in the API's log. A total that dips and comes back is counted once.

### Facebook Pages and Instagram

1. Create an app at [developers.facebook.com](https://developers.facebook.com), owned by your
   business portfolio, with the use cases **Manage everything on your Page** and **Manage
   messaging & content on Instagram**.
2. Add the redirect URI shown on AppHQ's Facebook and Instagram page.
3. Create a **Facebook Login for Business** configuration for Pages and Instagram accounts with
   `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `read_insights`,
   `instagram_basic` and `instagram_manage_insights`. A system-user token, which Unified login
   gives, and a user token both work.
4. Set `META_APP_ID`, `META_APP_SECRET` and `META_LOGIN_CONFIG_ID` on the API and redeploy.

One sign-in finds every Page you manage and the Instagram accounts linked to them. Facebook
brings a year of daily insights, and Instagram brings 90 days. Meta's sign-in lasts about 60 days, so
sign in again before the date shown on the page.

### YouTube

1. In Google Cloud, enable the **YouTube Data API v3** and the **YouTube Analytics API**.
2. Create an **OAuth client** of type **Web application**. Its consent screen needs the
   `youtube.readonly` and `yt-analytics.readonly` scopes. Add yourself as a test user while
   the app is in testing. If you also turn on [accounts](#accounts-and-access-requests-optional),
   their Google sign-in goes in this same project, as a second client.
3. Add the redirect URI shown on AppHQ's YouTube page.
4. Set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` on the API and redeploy.

Sign in once per channel (a brand account counts as a separate channel).

### Google Search Console (SEO)

Use a Google Cloud service account, either the one from Google Play or a new one. Enable the
**Google Search Console API** in its project, then in Search Console add its email to each website
(**Settings → Users and permissions**, Restricted is enough). Connect it in Settings → Integrations
and link each website to its app. 16 months of clicks, impressions and position are fetched.

### Disconnecting an account

Every connected account on an integration's page has **Disconnect**, for the organization's owners
and admins (a dashboard opened with the password counts as an owner). It asks the provider to
revoke AppHQ's access, then at once deletes the stored credentials and everything read through
that account: its videos or posts, daily numbers, store reviews and sync history. Its apps stay.

- **YouTube and TikTok** are revoked with Google and TikTok. **Facebook and Instagram** share one
  Meta sign-in, which is revoked with the organization's last Page or account connected through
  it. Revoking ends that person's grant everywhere, so the same channel, Page or account
  connected in another organization has to be connected again there.
- **Keys and service accounts** (App Store Connect, Google Play, RevenueCat, Search Console) can't
  be revoked by AppHQ. They stay valid until you revoke them where you made them; the dashboard
  says where.
- A failed revocation never stops the deletion. The dashboard then says where to remove AppHQ's
  access by hand.

Nothing on the platforms themselves is deleted.

### When an account loses access

Once a day the API checks that each YouTube, TikTok, Facebook, Instagram and RevenueCat account
still works, whether or not it is linked to an app, and whether or not scheduled syncs are on
(`SYNC_EVERY_HOURS=0`). The Integrations page lists the runs as **Daily account check**. An account
whose access is gone shows **Needs connecting again** and the date the loss was found.

**YouTube only:** a channel whose access stays lost for 28 days has its data deleted, as
Disconnect deletes it, unless it is connected again or works again first. YouTube's API policies
ask for this. The YouTube page shows the deletion date. The organization's owners and admins get
one email when the access is lost and one 7 days before the deletion, if the API has a mail
server: `SMTP_HOST` and `MAIL_FROM` (see
[Signing up with an email address](#signing-up-with-an-email-address)) and `PUBLIC_URL`, for the
link. No other source is ever deleted on its own: its data stays until you disconnect it.

Stored YouTube videos are also read again at least weekly (the last 365 days of videos on every
sync), and a video YouTube no longer returns is removed, with its own totals and history, within
about a week. The channel's daily numbers stay.

## Using the dashboard

- **The app switcher** at the top of each page picks one app or all of them; the choice and the
  range stay as you move between pages.
- **Overview** lists every app with its funnel numbers for the chosen range, compared with the
  period before. With one app chosen it shows that app's funnel, download flow, charts and posts
  with the download lift after each.
- **Social, SEO, Store and Monetisation** show one part of the funnel across all apps, or for the
  chosen app. Rates such as revenue per download only count apps and stores that
  report both numbers.
- **Ratings & reviews** opens on an **Overview**: each store's rating (every rating, with or
  without text) and how it moved in 30 days, and the written reviews, with those of the last 30
  days. With all apps chosen, a table has a row per app with its reviews to do, the ones with
  low-rated reviews to do first; with one app, how its written reviews spread over the stars.
- **Reviews** shows the reviews still **to do**; **Done** and **All** are beside it, with their
  counts. Search finds words in a review's title or text, its translation included; the filter
  button picks a store and a rating, each choice with how many reviews it holds and each
  shown as a chip that removes it, and the app is picked in the top bar. A review is done once it is
  answered, here or in the store's console, or you press **Mark as done** for one that needs no
  answer; an edited review is to do again, and reviews over two weeks old when first imported
  start done. The sidebar shows how many are to do across all apps. **Reply** answers a review
  in its store with the connected key (Apple checks a reply before it appears, usually within a
  day; a new reply replaces the old one), and the store's logo beside the date opens the review
  in App Store Connect or the Play Console.
- **Trends** charts written reviews over time stacked by their stars, each store's own rating
  on a scale fitted to it so small moves show, and new App Store ratings per day; then reviews by
  App Store country and by Google Play language, and the App Store rating per country. It can
  show one store.
- **Review attack alerts** compare an app's last 7 days of reviews with the 8 weeks before, and
  flag a wave that looks made up: far more reviews than usual or than downloads explain, stars
  piling up at 5 or 1, a sudden new country or language, near-identical or very short texts, or
  a jump in App Store ratings. Two signs make a banner on the inbox; it shows the numbers, the
  suspicious reviews as a CSV, and a drafted report with where to send it to Apple and Google.
  AppHQ never reports anything itself, and a sign is not proof: a launch can look the same.
- **Settings → Reviews** saves replies to reuse, and with AI on, instructions for every drafted
  reply and for each app's. Reviews are translated into each person's language, set in
  **Preferences**.
- **The monthly recap** sums up the last month in up to four image cards (headline numbers,
  revenue by app, the funnel, and revenue over the last 12 months). Overview links to it from
  the last day of a month through the 7th of the next; its address is `/recap`. Each card on
  the page is the full-size image: right-click it (or press and hold on a phone) to copy or
  save it, or use **Download** to choose cards and get them as images or as one PDF for
  LinkedIn. **Hide app names** writes "App 1", "App 2" in place of the names, on the page and
  in everything copied or downloaded, and is remembered per browser. The recap moves to the new
  month on that month's last day.
- **Settings**, at the bottom of the sidebar, holds **Apps** (which iOS and Android apps,
  RevenueCat project, website and social accounts make up each app) and **Integrations** (the
  services the dashboard reads). Its count adds what waits for a decision and the integrations
  that need connecting again. **Members** lists who can open the dashboard, **Account** shows
  how you signed in and has **Sign out**, and **Preferences** picks a light, dark or system
  theme, remembered per browser, and your language, kept with your account (with the dashboard
  password, the organization's, shared by everyone who uses it). Only English for now.
- **Privacy mode**, also at the bottom of the sidebar, blurs names, icons, handles, captions and
  reviews while keeping numbers readable. It is remembered per browser.

Correlation is not attribution: "lift" after a post compares downloads with the days before it,
and the funnel and flow charts never claim that a specific view caused a specific download.

### AI for reviews (optional)

With `ANTHROPIC_API_KEY` set on the `api` application, every review written in another language
than yours is translated with [Claude](https://www.anthropic.com/claude), and the inbox can draft
replies. It is off without the key, and everything else works the same.

Translation runs by itself: after each sync, and when someone opens the inbox while reviews
still wait, older ones included. Each review is translated once per language people in the
organization use, and kept. A Google Play review that reports your language is never sent; App
Store reviews don't say which language they are in, so each is sent once to find out.
`REVIEWS_TRANSLATION_MODEL` picks the model for this (default `claude-haiku-5-5`, well under a
dollar for a thousand reviews), and `REVIEWS_AI_MODEL` the one that drafts replies (default
`claude-opus-5-5`).

Only what a task needs is sent to Anthropic's API: the text and stars of the reviews to translate
or answer, the app's name, and the instructions you wrote in Settings → Reviews. Never a
reviewer's name, your store accounts or your numbers. A drafted reply is never sent to a store
until you press **Send reply**.

## Upgrading

The API applies new migrations when it starts. Some upgrades need a note:

- **Migrations 0013 to 0015** (daily numbers per connected account, the daily account check, and
  no stored sign-in tokens). Accounts that had already lost access count their 28 days from the
  upgrade, so no YouTube channel's data is deleted without notice. The tokens Google and GitHub
  returned at sign-in, stored by earlier versions, are deleted; nobody has to sign in again. An
  app with several accounts of one social platform keeps its older days as one combined row until
  a sync reads them again, per account. To re-read as far back as each platform serves, run this
  once where you have a shell:

  ```sh
  cd apps/api && npm run cli -- sync --days 400 --source youtube --source facebook --source instagram
  ```

  TikTok needs nothing: its daily views are worked out again from the stored videos on every
  sync. Days a platform no longer serves, and TikTok's past follower counts, stay combined. The
  dashboard's numbers are the same either way; only disconnecting one of those accounts then
  removes the combined days with it.

## Development

| Where | Command | What it does |
|---|---|---|
| `apps/api` | `npm test` | Unit tests. With `TEST_DATABASE_URL` set (database name ending in `_test`, a login that may create roles), also the Postgres tests |
| `apps/api` | `npm run typecheck` | Type check |
| `apps/api` | `npm run db:generate` | Create a migration after changing `src/db/schema.ts` |
| `apps/api` | `npm run cli -- sync` | Run every connector over the last 7 days, for every organization |
| `apps/api` | `npm run cli -- seed` | Replace the demo apps with freshly generated data, in `default` |
| `apps/api` | `npm run cli -- add-owner --email <address>` | Make an account an owner of `default`; once approved, it opens the dashboard there |
| `apps/web` | `npm test` | Unit tests of the dashboard server's password rules and of what analytics and error reports may send |
| `apps/web` | `npm run typecheck` | Type check |
| `apps/web` | `npm run build` then `npm run start` | Production build and server |

Every CLI command but `migrate` also takes `--organization <slug>`.

The UI is built from [shadcn/ui](https://ui.shadcn.com) components in
`apps/web/src/components/ui`, themed by the tokens in `apps/web/src/styles.css`. Add one with
`npx shadcn@latest add <name>` from `apps/web`.

Each connector's base URL can be pointed at a stand-in for testing, for example
`TIKTOK_API_URL`, `META_GRAPH_URL`, `GOOGLE_STORAGE_URL` and `REVENUECAT_API_URL`.

## License

AppHQ is licensed under the [GNU Affero General Public License v3.0](LICENSE). You can use,
change and self-host it freely. If you run a modified version as a service for other people,
you must publish your changes under the same license.

The AppHQ name and logo are not covered by the code license. Please don't use them for your own
hosted version or fork.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, follow
[SECURITY.md](SECURITY.md) instead of opening a public issue.

## Disclosure

The Cloudways links in this README are affiliate links. If you sign up through them, I may earn
a commission at no extra cost to you.
