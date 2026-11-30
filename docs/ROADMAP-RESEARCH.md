# Customer updates, signatures, payments and voice quotes: research and plan

Researched November 30, 2026. What HousecallPro (HCP) and ServiceTitan do, what the
rules are, what an iPhone home-screen web app can and can't do, and how we'd build
each piece. Sources are linked inline.

---

## 1. Customer notifications

### What HCP does today

- **On my way:** a text goes out when the tech taps "On my way", naming whichever
  employee tapped it. Text only, no email.
  ([HCP help](https://help.housecallpro.com/en/articles/357613-customer-notifications-overview))
- **Reminders** before the appointment, plus "On my way" texts **with live GPS tracking**.
  ([HCP scheduling](https://www.housecallpro.com/features/scheduling-software/))
- **Review requests** sent automatically by text and email when the job is marked finished.
  ([HCP reviews FAQ](https://help.housecallpro.com/en/articles/11481139-reviews-faqs))
- **Follow-ups:** review requests, payment reminders, rebooking prompts.
  ([HCP follow-up guide](https://www.housecallpro.com/resources/how-to-automate-customer-follow-ups-home-services/))

### What we'd send, and when

| Moment | Customer gets | Channel |
|---|---|---|
| Job booked | Date, time window, tech name, what to expect | Text + email |
| Day before | Reminder with reschedule link | Text |
| **On my way** | Tech's **photo, name and short bio**, ETA, link to a "your technician" page | Text |
| Quote sent | Link to the quote (current Present view, saved in the database) | Text and/or email |
| **Quote approved** | Thank-you, and a **signed PDF copy** of what they approved | Email (+ text link) |
| **Job finished** | Summary of work done, before/after photos, warranty certificate, invoice with **Pay now** | Text + email |
| Paid | Receipt | Email |
| **Review request** | Thanks + one-tap Google review link, same day, to **every** customer | Text |
| Quote not approved | Gentle follow-up at 2 and 7 days | Text/email |
| Safety Club / tune-up due | Annual reminder with booking link | Text/email |

Customer replies to any text land in a shared inbox in the app.

The tech gets **push notifications** (new job assigned, quote approved, payment
received). iPhone and iPad support web push for home-screen apps on iOS 16.4+. The
user must open the app from its icon and tap a button to allow it.
([OneSignal docs](https://documentation.onesignal.com/docs/en/web-push-for-ios))

### Live GPS tracking: the iPhone limit

A home-screen web app **cannot run in the background on iPhone**, so it can't keep
sending location after the screen locks or another app opens.
([MobiLoud](https://mobiloud.com/blog/progressive-web-apps-ios))

What we can do:

1. **ETA at the moment you tap On my way.** Take the phone's location once,
   ask a maps service for drive time, and put "arriving about 2:40 PM" in the text.
   Reliable, and what most customers actually want.
2. **Live map while the app stays open on screen**, e.g. phone on a dash mount with
   the app open. Stops updating if the screen locks.
3. **True background live tracking** needs the native app (see section 6).

Recommendation: ship 1 first; add 2 if you want it.

### Review requests: Google's rules

- Ask **every** customer, not only the happy ones. Sending "How did we do?" first and
  only passing 4–5 star answers to Google is **review gating**, which Google prohibits.
  The FTC also treats selectively soliciting positive reviews as a possible violation.
  ([Spokk summary of Google + FTC policy](https://www.spokk.io/blog/google-review-gating))
- **No incentives** (discounts, freebies) for reviews.
  ([Google Business Profile help](https://support.google.com/business/answer/16816815?hl=en-GB))
- Best timing is the same day the job is finished.
  ([HCP guide](https://www.housecallpro.com/resources/how-to-ask-for-google-reviews/))

Your direct review link is already in the website config:
`https://g.page/r/CUKhGHsgGj3yEAE/review`.

### Texting rules (A2P 10DLC)

US carriers only deliver business texts from numbers registered for 10DLC.
([MessageCentral](https://www.messagecentral.com/10dlc))

- A business **with an EIN must register as a Standard brand**, not Sole Proprietor;
  sole-prop applications from businesses with a tax ID get rejected.
  ([Twilio](https://www.twilio.com/en-us/blog/insights/best-practices/improving-your-chances-of-a2p10dlc-registration-approval))
- Cost: about **$46 one-time** (brand + vetting), **$15 per campaign review**, then
  roughly **$1.50–$10/month** per campaign, plus per-message fees.
  ([smscomparison](https://www.smscomparison.com/docs/10dlc-registration/))
- Vetting takes **up to five business days** when it goes smoothly. A vague opt-in
  description or **missing privacy policy** sends you back to the start.
  ([Reverbico](https://reverbico.com/blog/a2p-10dlc-registration/))

What we need before applying: a privacy policy page with an SMS section on
truesafegaragedoors.com, opt-in wording on the booking/contact form, and STOP/HELP
handling (built into the app). Appointment and job texts are transactional.
Promotional texts (specials, seasonal offers) need separate, explicit consent.

---

## 2. Signatures

### The law, briefly

E-signatures are legally binding for most business and consumer transactions in the
US under the federal ESIGN Act and UETA, which nearly every state has adopted.
([Noca summary](https://noca.ai/electronic-signatures-legally-binding/))
Validity rests on four things: **intent to sign, consent to do business
electronically, association of the signature with the record, and record retention.**
([Juro](https://juro.com/learn/esign-act-ueta))

### What we'd capture on every signature

- Signer's typed name + drawn signature (already in the app)
- A consent checkbox: "I agree to sign electronically and receive records electronically"
- Date/time, IP address, device/browser
- A **fingerprint (hash) of the exact quote version** they signed, so it can be shown
  later that nothing changed after signing
- A **PDF of the signed document**, stored and emailed to the customer

### What gets signed

| Document | When |
|---|---|
| Quote approval / work authorization | Before work starts |
| **Safety acknowledgment** (`docs/TrueSafe-Safety-Acknowledgment.pdf` in the main repo) | Before work, or with approval |
| Change order | If the job changes on site |
| Job completion sign-off | When finished, alongside the invoice |

This is not legal advice. Have a Texas attorney look over the approval and
safety-acknowledgment wording once, since those are the documents you'd rely on in
a dispute.

---

## 3. Payments (Stripe)

- **Pay from the quote or invoice link:** Apple Pay, Google Pay, card.
- **Deposit on approval** (e.g. 50% on new doors), balance on completion.
- **Pay over time:** Stripe Checkout can offer Affirm/Klarna on larger tickets like
  $3–4k doors. You're paid in full, the customer pays in installments.
- **Safety Club** as a real recurring membership (Stripe subscriptions).
- **In person:** a QR code / pay link on your screen (customer pays on their phone),
  or a Stripe smart card reader. **Tap to Pay on iPhone needs the native app**:
  Stripe offers it only in its iOS/Android SDKs, and the JavaScript SDK is for
  smart readers only.
  ([Stripe docs](https://docs.stripe.com/terminal/designing-integration))

---

## 4. Voice: "talk, and it builds the quote"

### What the big platforms do

ServiceTitan has **Atlas**, an AI assistant in its mobile app that answers techs'
questions about estimates, customer history and equipment.
([ServiceTitan help](https://help.servicetitan.com/mobile/docs/use-atlas-in-mobile))
HCP's AI (CSR AI) is aimed at answering phone calls and booking jobs.
([HCP AI tools](https://www.housecallpro.com/resources/ai-for-home-service-business/))
Neither one advertises "describe the job out loud and get a priced
good/better/best quote", so this would be ahead of both.

### How it would work

1. Tap the mic and talk: *"John Smith, 412 Oak Ridge. Left torsion spring broke,
   sixteen by seven steel-back insulated, about twelve years old, cables are frayed,
   opener is an old Chamberlain chain drive. Give him the spring packages and add
   opener options."*
2. The recording is sent to our server and transcribed.
3. The AI turns it into a draft quote, and it may **only choose items from your
   pricebook by ID**. Prices always come from your pricebook, never from the AI, so it
   can't invent a price. It fills in the customer name and address, picks a template,
   adds the heavy-door upcharge if the door calls for it, writes the note to the
   customer, and lists anything it wasn't sure about ("Which wire size?").
4. You see the draft, fix anything, and present it. **Nothing goes to a customer
   without you reviewing it.**

Later steps once that works:
- Follow-up by voice: "Make the middle one the recommended one, and add rollers."
- Ask questions like Atlas: "What springs did we put on at this address last time?"
- After the job: talk through what you did, and it writes the job summary and the
  customer-facing notes.

### Cost

Transcription is about **$0.0045 per minute** with OpenAI's current recommended
model, `gpt-transcribe`.
([Hackceleration](https://hackceleration.com/labs/alternatives/whisper-alternatives))
Building the quote from the transcript is a few cents. A 1-minute voice quote costs
well under 5¢.

Note: OpenAI **deprecated** `whisper-1` and the `gpt-4o-*-transcribe` models on
August 26, 2026, and they **shut down February 26, 2027**. Build on the new models
from day one. ([OpenAI docs](https://developers.openai.com/api/docs/guides/speech-to-text))

### The iPhone microphone catch

Recording in a home-screen web app works, but has a history of bugs. Apple's own
forum this year has reports of recording working the first time, then not starting
after the app is closed and reopened, while the same page in Safari works every time.
([Apple developer forums](https://developer.apple.com/forums/thread/797987))

So we'd build it with two ways in, both feeding the same AI step:

1. **In-app record button** (best experience, try first).
2. **"Talk or type" box using the iPhone keyboard's dictation mic.** Works in any
   text field, every time, no permissions. If the record button ever misbehaves,
   you tap the box, tap the keyboard mic, and talk.

I'll test the record button on your actual iPhone and iPad before relying on it.

A full back-and-forth voice conversation (AI talks back) is possible later, but it
has more ways to break on iPhone. Start with talk → draft quote.

---

## 5. Other things worth stealing from HCP / ServiceTitan

| Feature | Why it's worth it for TrueSafe |
|---|---|
| **Door records per address**: size, spring wire/ID/length, opener model, install date | The next visit to that address already knows the springs. Great for warranty claims and Safety Club tune-ups. |
| **Inspection checklist → customer report** | You already sell a "21-point tune-up" and "written safety report"; generate it from a checklist with photos. |
| **Before/after photos** on jobs | Goes in the job-finished message and protects you in disputes. |
| **"Your technician" page** (photo, bio, years, background-checked) | Linked from On my way. Customers open the door to a face they've seen. |
| **Reports**: close rate, average ticket, **option mix** (good/better/best %) | Shows whether you're hitting Crisara's ~15/74/11 premium/middle/economy mix. |
| **Customer portal** | One link for all their quotes, invoices and warranties. |
| **Online booking** from the website | Replaces HCP booking when you leave. |
| **QuickBooks sync** | If your bookkeeper uses it. |
| **AI call answering** (later) | HCP and ServiceTitan both sell this; dedicated trade services run about $449–$789/mo. ([Rapid Developers](https://rapidevelopers.com/ai-agents/ai-receptionist-for-hvac)) |

---

## 6. When a native app becomes worth it

Everything above works as the current home-screen web app **except**:

- Tap to Pay on iPhone (Stripe requires the iOS SDK)
- Live GPS tracking while the phone is locked or in another app
- Rock-solid background microphone use

When you want those, we wrap this same app as a real iPhone app (Capacitor). Same
code and screens, plus those native features, distributed through the App Store or
privately to your techs. Not needed for the first stages.

---

## 7. Suggested order

| Stage | What | Depends on |
|---|---|---|
| **1** | Login, team + roles, cloud saving and sync, offline | Muse's setup |
| **2** | Real quote links saved in the database, e-signature with audit trail + signed PDF, email sending | Stage 1, Resend |
| **3** | Stripe: deposits, pay links, invoices, receipts | Stripe account |
| **4** | **Voice → draft quote** | Stage 1, OpenAI API key |
| **5** | Jobs + schedule, On my way with ETA, job finished, review requests, two-way texting | Stage 1, **10DLC approval (start now)** |
| **6** | Door records, checklists/reports, photos, reports, online booking | Stage 5 |
| Later | Native app wrapper: Tap to Pay, live tracking | When wanted |

Voice could move earlier: it only needs stage 1 (your pricebook in the database)
and an OpenAI key.

**Start the 10DLC registration now**, even before texting is built. It's the slowest
part, and the app can't text customers until it's approved.
