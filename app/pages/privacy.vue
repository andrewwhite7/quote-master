<script setup lang="ts">
// Public SquatchFlow privacy policy (App Store requires a URL that works
// signed out). No account, no app shell. SMS wording lives on /sms-privacy.
definePageMeta({ layout: false, colorMode: 'light' })
useHead({
  title: 'Privacy Policy · SquatchFlow',
  meta: [{ name: 'description', content: 'What SquatchFlow collects, who processes it, and how a company can export or delete its data.' }],
})
</script>

<template>
  <main class="privacy">
    <article>
      <h1>Privacy Policy</h1>
      <p class="business">SquatchFlow</p>
      <p class="updated">Last updated: December 10, 2026</p>

      <p>SquatchFlow is an app that helps service businesses build quotes and invoices, schedule jobs, and get paid. This policy explains what information the app handles and who helps us run it.</p>

      <h2>Information we collect</h2>
      <ul>
        <li><strong>Account data:</strong> your name and email address, used to sign you in and identify you to your team.</li>
        <li><strong>Company data you enter:</strong> your company profile, price book, customers (names, addresses, phone numbers, email addresses), quotes, invoices, and jobs.</li>
        <li><strong>Job photos:</strong> photos you attach to jobs, quotes, or equipment records.</li>
        <li><strong>Address lookups:</strong> addresses you type may be sent to Google Maps to suggest and verify locations.</li>
      </ul>

      <h2>How we use it</h2>
      <p>We use this information only to provide the app to you and your company: signing you in, storing and syncing your work, sending the emails you ask us to send, and collecting payments. We do not sell customer data, and we do not use it for advertising.</p>

      <h2>Services that process data for us</h2>
      <ul>
        <li><strong>Stripe</strong> processes payments. Card details go directly to Stripe. SquatchFlow does not store card numbers.</li>
        <li><strong>Resend</strong> delivers transactional email, such as sign-in links, quotes, and receipts.</li>
        <li><strong>Supabase</strong> provides hosting and database and file storage for account, company, and photo data.</li>
        <li><strong>Google Maps</strong> provides address lookups.</li>
      </ul>
      <p>These providers receive only what they need to do their job and are bound by their own privacy terms.</p>

      <h2>Text messages</h2>
      <p>Companies that use SquatchFlow may send text messages to their own customers. For how those messages work and how to opt out, see the <NuxtLink to="/sms-privacy">SMS Privacy Policy</NuxtLink>.</p>

      <h2>Export and deletion</h2>
      <p>You can delete your account in the app under Settings. If you are the only member of a company, deleting your account deletes that company's data too. A company can also ask us to export or delete its data at any time by contacting us from the email address on its account. We will confirm the request and complete it within a reasonable time.</p>

      <h2>Security and retention</h2>
      <p>Data is encrypted in transit and access is limited to signed-in members of the owning company. We keep company data while the account is active and remove it when the company is deleted, except where the law requires us to keep records.</p>

      <h2>Contact</h2>
      <p>Questions about this policy, or a request to export or delete your company's data, email us at <a href="mailto:support@squatchflow.com">support@squatchflow.com</a>.</p>

      <h2>Changes</h2>
      <p>If we change this policy, we will update the date above.</p>
    </article>
  </main>
</template>

<style scoped>
.privacy {
  min-height: 100vh;
  background: var(--color-surface);
  color: var(--ink, #0f172a);
  padding: calc(var(--safe-top, 0px) + 40px) 22px calc(var(--safe-bottom, 0px) + 56px);
  font-size: var(--qm-text-lg);
  line-height: 1.65;
}
article { max-width: 720px; margin: 0 auto; }
h1 { font-size: var(--qm-text-3xl); line-height: 1.2; letter-spacing: -.02em; color: var(--navy, #1b3a5c); }
h2 { margin: 32px 0 12px; font-size: var(--qm-text-xl); color: var(--navy, #1b3a5c); }
.business { margin: 6px 0 4px; font-size: var(--qm-text-xl); font-weight: 700; color: var(--navy, #1b3a5c); }
.updated { margin-bottom: 28px; color: var(--muted, #64748b); }
p { margin: 0 0 20px; }
ul { margin: 0 0 20px; padding-left: 22px; }
li { margin-bottom: 10px; }
strong { font-weight: 800; }
a { color: var(--blue, #1f6fcf); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; display: inline-block; min-height: 44px; line-height: 44px; }
a:focus-visible { outline: 3px solid var(--blue, #1f6fcf); outline-offset: 3px; border-radius: 3px; }
@media (max-width: 480px) {
  .privacy { font-size: var(--text-body); padding-left: 18px; padding-right: 18px; }
}
</style>
