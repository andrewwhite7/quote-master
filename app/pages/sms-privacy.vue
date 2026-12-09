<script setup lang="ts">
// Public SMS privacy policy for A2P 10DLC registration. No account, no app
// shell: carriers and customers must be able to read it signed out.
import { callUrl } from '~/utils/phone'

definePageMeta({ layout: false, colorMode: 'light' })
const tel = callUrl('(469) 238-1831')
useHead({
  title: 'SMS Privacy Policy · TrueSafe Garage Door Repair',
  meta: [{ name: 'description', content: 'How TrueSafe Garage Door Repair uses text messages, and how to opt out.' }],
})
</script>

<template>
  <main class="privacy">
    <article>
      <h1>SMS Privacy Policy</h1>
      <p class="business">TrueSafe Garage Door Repair</p>

      <p>TrueSafe Garage Door Repair (True Safe Garage Doors LLC) sends text messages to customers who have booked service with us or asked us to contact them about a repair. Messages include appointment confirmations, appointment reminders, "on my way" notifications, quote and invoice links, and a request to review your service after the job is complete.</p>

      <p>By providing your mobile number and booking service or submitting a request on our website, you agree to receive these service-related text messages. Message frequency varies based on your service activity. Message and data rates may apply.</p>

      <p>Reply <strong>STOP</strong> at any time to opt out of text messages. Reply <strong>HELP</strong> for assistance. Opting out does not affect our ability to contact you by phone or email about your service.</p>

      <p>We do not sell your information. Mobile information will not be shared with third parties or affiliates for marketing or promotional purposes.</p>

      <p class="questions">Questions: call <a :href="tel">(469) 238-1831</a> or email <a href="mailto:truesafegaragedoors@gmail.com">truesafegaragedoors@gmail.com</a>.</p>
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
.business { margin: 6px 0 28px; font-size: var(--qm-text-xl); font-weight: 700; color: var(--navy, #1b3a5c); }
p { margin: 0 0 20px; }
strong { font-weight: 800; }
a { color: var(--blue, #1f6fcf); text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
a:focus-visible { outline: 3px solid var(--blue, #1f6fcf); outline-offset: 3px; border-radius: 3px; }
.questions { margin-top: 28px; padding-top: 20px; border-top: 1px solid var(--line, #e4e8ee); }
@media (max-width: 480px) {
  .privacy { font-size: var(--text-body); padding-left: 18px; padding-right: 18px; }
  h1 { font-size: var(--qm-text-3xl); }
}
</style>