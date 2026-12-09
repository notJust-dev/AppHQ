import { createFileRoute } from '@tanstack/react-router'
import { CompanyDetails, ContactEmail, LegalPage, OPERATOR, legalMeta, requireHostedLegalPages } from '@/components/Legal'

/**
 * The privacy policy of the hosted AppHQ at apphq.io. Public, outside the login, and only on a
 * server with APPHQ_HOSTED (see server/site.ts). Keep it true to what the code does: if a change
 * collects something new or sends data somewhere new, update this page in the same change.
 */
export const Route = createFileRoute('/privacy')({
  beforeLoad: requireHostedLegalPages,
  head: () => ({
    meta: legalMeta('Privacy policy', 'What AppHQ collects, why, and how to have it removed.'),
  }),
  component: PrivacyPage,
})

function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy">
      <p>
        AppHQ is run by {OPERATOR}, a company registered in Spain. This page explains what we collect
        on apphq.io, why, and what you can ask us to do with it. For any question or request, email{' '}
        <ContactEmail />.
      </p>

      <h2>Who is responsible for your data</h2>
      <p>The data controller is:</p>
      <CompanyDetails />

      <h2>The waitlist</h2>
      <p>When you join the waitlist we store:</p>
      <ul>
        <li>your email address and the date you signed up,</li>
        <li>where you signed up (for example, the landing page),</li>
        <li>
          any answers you choose to give to the follow-up questions about your apps, such as how many
          apps you run, the tools you use and your rough monthly revenue. Every question is optional.
        </li>
      </ul>
      <p>
        We use this to email you when AppHQ opens and to decide what to build first. We rely on your
        consent, which you give by joining. You can withdraw it at any time by emailing us, and we'll
        delete your entry. Deleting your AppHQ account deletes your entry too. Otherwise we keep it
        until AppHQ opens and you've had the chance to sign up, then delete the entries of people who
        didn't.
      </p>

      <h2>Asking for access</h2>
      <p>
        When you sign in with Google or GitHub to ask for access, we store your name and email
        address as the provider gives them to us, whether the provider has confirmed the address,
        which provider you used, your account id there and the permissions you granted, and whether
        and when you asked. We don't keep the tokens the provider returns when you sign in, and we
        don't ask the provider for anything else.
      </p>
      <p>
        When you create an account with an email address and a password instead, we store the address,
        your password in a hashed form that we can't read, and whether and when you asked. We email you
        a code to confirm the address and, if you ask for one, a link to choose a new password. An
        address that is never confirmed gets no account and isn't saved to our database.
      </p>
      <p>
        We use this to let you in when your account is ready and to email you about it. We rely on
        your consent, which you give by signing in or creating an account. You can delete your account
        yourself at any time; see <a href="#deleting-your-data">Deleting your data</a>.
      </p>
      <h2>Technical data</h2>
      <p>
        To stop abuse, the site uses your IP address to limit how often you can sign in, create an
        account or join the waitlist, and counts how many emails it has sent to an address. Both are
        held in memory for up to an hour and not saved to our database. Our hosting
        provider and Cloudflare, which sits in front of the site, may keep standard request logs,
        including IP addresses, for a short time for security and troubleshooting.
      </p>

      <h2>Usage analytics</h2>
      <p>
        We use PostHog, hosted in the United States, to understand how the site is used: which pages
        are visited, where visitors came from (such as a YouTube video), whether they joined the waitlist, and which
        parts of the dashboard are used. Each event includes the page address, your browser and device
        type, and an approximate location based on your IP address. Your IP address itself isn't kept.
      </p>
      <ul>
        <li>
          It's cookieless: nothing is stored in your browser, and we can't recognise you from one visit
          to the next.
        </li>
        <li>
          It records that something was clicked, not what it said: the text and attributes of everything
          on the page are masked, so the numbers in your dashboard are never sent.
        </li>
        <li>Your email address is never sent to PostHog, and there are no session recordings.</li>
      </ul>
      <p>
        We rely on our legitimate interest in improving AppHQ. If you'd rather not be counted, an ad or
        tracker blocker that blocks our <code>/ingest</code> path will stop it.
      </p>

      <h2>Cookies</h2>
      <p>
        We don't use analytics or advertising cookies. Signing in sets a session cookie, which is
        needed to keep you signed in; a Google or GitHub
        sign-in also sets a short-lived cookie that lets it finish safely. Your light or dark theme
        choice is kept in your own browser and never sent to us.
      </p>

      <h2>Accounts connected to the dashboard</h2>
      <p>
        When you connect an account such as the App Store, Google Play, RevenueCat, TikTok, Instagram,
        Facebook, YouTube or Google Search Console, AppHQ reads the data needed to show it in your
        dashboard: app and store statistics, revenue figures, reviews, posts and their view counts. It
        stores that data and the access credentials in the AppHQ instance's own database, with the
        credentials encrypted. <a href="#protecting-your-data">How we protect your data</a> has the
        details.
      </p>
      <ul>
        <li>This data is used only to show your numbers back to you in the dashboard.</li>
        <li>
          It isn't sold, shared with anyone else, used for advertising or used to train AI models. Our
          usage analytics never include it.
        </li>
        <li>
          Translating reviews and drafting replies with AI is off unless the AppHQ instance is set up
          with an Anthropic API key. When it is on, the text and stars of reviews that may be in
          another language than yours are sent to Anthropic to translate them, and when you draft a
          reply, the review's text and stars, the app's name and the reply instructions you wrote
          are sent to produce that draft. Reviewers' names, your store accounts and your numbers are
          never sent. Nothing else goes to an AI service.
        </li>
        <li>
          Replies to reviews are posted to the App Store or Google Play only when you press Send
          reply, with the key you connected. AppHQ never posts or reports anything on its own.
        </li>
        <li>
          You can disconnect an account in AppHQ at any time, which deletes its credentials and data
          there, or revoke AppHQ's access from the provider's own settings. For YouTube, and for
          signing in with Google, that is the{' '}
          <a href="https://security.google.com/settings/security/permissions">
            Google security settings page
          </a>
          . What each of these deletes, and when, is under{' '}
          <a href="#deleting-your-data">Deleting your data</a>.
        </li>
      </ul>
      <p>
        AppHQ uses YouTube API Services to read the YouTube channels you connect: the channel's name,
        handle and subscriber count, its videos with their titles, publish dates, length and view, like
        and comment counts, and the channel's daily views, likes, comments and shares. Google's own
        handling of your data is described in the{' '}
        <a href="https://www.google.com/policies/privacy">Google Privacy Policy</a>.
      </p>
      <p>
        AppHQ's use and transfer of information received from Google APIs follows the{' '}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>

      <h2 id="protecting-your-data">How we protect your data</h2>
      <p>
        These safeguards apply to everything AppHQ stores, including the Google user data it receives
        when you sign in with Google or connect a YouTube channel.
      </p>
      <ul>
        <li>
          Encryption in transit: apphq.io is served only over HTTPS, and AppHQ reaches Google and the
          other providers over HTTPS, so your data is encrypted whenever it travels.
        </li>
        <li>
          Encryption of credentials: the access and refresh tokens that Google and the other
          providers give us are encrypted with AES-256-GCM before they are saved, and the key is kept
          outside the database. They are decrypted only on our server, at the moment AppHQ reads your
          data from the provider, and are never sent to your browser.
        </li>
        <li>
          Read-only access: AppHQ asks Google only for permission to read. It can't upload, edit or
          delete anything on your YouTube channel or in your Google account.
        </li>
        <li>
          Separation between customers: each organization's data is kept apart. Every request is
          checked against the organization of the signed-in account, and the database enforces the
          same rule itself with row-level security.
        </li>
        <li>
          Signing in: the dashboard opens only for a signed-in member of your organization. Passwords
          are stored hashed, the session cookie can't be read by scripts and is sent only over HTTPS,
          and sign-in attempts are rate limited.
        </li>
        <li>
          Access by us: only the people who run AppHQ can reach the production servers and database.
          We don't look at your connected data unless you ask us to, for example to fix a problem you
          report, or it's needed to keep the service secure or to comply with the law.
        </li>
        <li>
          Open code: AppHQ is open source, so anyone can check how it handles data. To report a
          security problem, follow our{' '}
          <a href="https://github.com/notJust-dev/AppHQ/security/policy">security policy</a>.
        </li>
      </ul>
      <p>
        No system is perfectly secure. If a breach ever affects your data, we'll tell you and the data
        protection authority, as the GDPR requires.
      </p>

      <h2 id="deleting-your-data">Deleting your data</h2>
      <p>
        AppHQ keeps a connected account's data and credentials, so the dashboard can show your
        history, until you disconnect the account or delete the organization. A YouTube channel's
        data is also deleted once AppHQ has been without access to it for 28 days, as described below.
      </p>
      <p>
        <strong>Disconnecting an account.</strong> The owners and admins of an organization can
        disconnect any of its connected accounts from that account's page in Settings, Integrations.
        AppHQ first asks the provider to revoke its access: Google for YouTube, TikTok, and Meta for
        Facebook and Instagram, where the access of one sign-in is revoked with the last Page or
        account the organization connected through it. Then AppHQ deletes from its database, at once,
        the stored credentials and everything it read through that account: its videos or posts, its daily
        numbers, the reviews of its store apps and its sync history. If the provider doesn't confirm
        the revocation, the deletion still goes ahead, and the dashboard tells you where to remove
        AppHQ's access yourself. The keys and service accounts you give AppHQ for the App Store,
        Google Play, RevenueCat and Google Search Console can't be revoked by AppHQ: they stay valid
        until you revoke them where you made them.
      </p>
      <p>
        <strong>Deleting an organization.</strong> An owner signed in with their account can delete
        the whole organization in Settings, Members, after typing its name. AppHQ asks each provider
        to revoke its access, then deletes, at once, everything the organization holds: its
        connected accounts and their credentials, numbers, posts, reviews, sync history, apps,
        memberships and invitations. Its other members lose access to it.
      </p>
      <p>
        <strong>Deleting your account.</strong> You can delete your account in Settings, Account, or
        on the Request access page, after typing your email address. That deletes your account, how
        you sign in, your sessions, any pending codes and password reset links, the invitations to
        your address and the ones you sent, and your waitlist entry and answers. An organization you
        alone belong to is deleted with it, as above. If you are the only owner of an organization
        that has other members, first make someone else an owner or delete the organization;
        otherwise you simply leave it.
      </p>
      <p>
        <strong>Removing AppHQ's access at the provider.</strong> AppHQ checks every YouTube, TikTok,
        Facebook, Instagram and RevenueCat account at least once a day. When it finds that it can no longer read
        a YouTube channel, for example because you removed AppHQ on the{' '}
        <a href="https://security.google.com/settings/security/permissions">
          Google security settings page
        </a>
        , it deletes the data it stored from that channel after 28 days, unless the channel is
        connected again or starts working again first. The organization's owners and admins get an
        email when the access is lost and another 7 days before the deletion, and the YouTube page in
        Settings, Integrations shows both dates. For every other provider, AppHQ can no longer read
        the account, and what it has already stored stays until you disconnect the account or delete
        the organization.
      </p>
      <p>
        AppHQ also reads the videos it stored from a YouTube channel again at least once a week. A
        video that YouTube no longer returns, for example one you deleted on YouTube, is removed from
        AppHQ with its numbers within about a week. The channel's daily numbers stay.
      </p>
      <p>
        Deleting something in AppHQ never deletes anything on YouTube, TikTok, Facebook, Instagram,
        the App Store, Google Play, RevenueCat or Search Console. To delete something there, use that
        platform.
      </p>
      <p>
        You can still email <ContactEmail /> from the address you use with AppHQ and say what to
        delete. We delete it within 7 days and email you when it's done.
      </p>

      <h2>Who processes data for us</h2>
      <ul>
        <li>Cloudways, which hosts the servers and database.</li>
        <li>Cloudflare, which serves the site and protects it from attacks.</li>
        <li>PostHog, for the usage analytics described above, on its US servers.</li>
        <li>
          Resend, which delivers the emails we send you, such as sign-up codes, password reset links
          and the notices about a YouTube channel AppHQ can no longer read. It keeps a record of each
          email for 30 days, on its US servers.
        </li>
        <li>
          Anthropic, when AI for reviews is turned on, to translate reviews and draft replies as
          described above, on its US servers.
        </li>
      </ul>
      <p>
        These providers may process data outside your country, including in the United States, under
        their own safeguards for international transfers.
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask to see the data we hold about you, correct it, delete it or receive a copy of it.
        Email <ContactEmail /> and we'll reply within one month. You can also complain to a data
        protection authority: in Spain, the{' '}
        <a href="https://www.aepd.es">Agencia Española de Protección de Datos</a>, or the authority
        where you live.
      </p>

      <h2>Children</h2>
      <p>AppHQ is for app developers and isn't meant for anyone under 16.</p>

      <h2>Changes</h2>
      <p>
        If we change this policy, we'll update the date at the top. If a change affects how we use data
        you've already given us, we'll email you first.
      </p>
    </LegalPage>
  )
}
