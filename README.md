# Quote Master

Good / better / best quotes for TrueSafe Garage Door Repair. Nuxt 4 SPA, installable as a PWA on iPhone and iPad, deployed on Vercel.

## Run

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
```

## How it works

- **Quotes** start from a template (Springs, Openers, Doors) or blank. Add more options from any template, edit line items, bullets, ribbon, and optional extras.
- **Present** is the hand-the-iPad-over view. Customer picks an option, ticks extras, signs. Approval saves on the quote.
- **Share link / Text to customer** sends a link with the whole quote packed into the URL after `#`. No database, nothing hits a server. Costs and customer phone/email are stripped. The customer's "Approve" opens a pre-filled text to the business phone.
- **Templates** and **Pricebook** are edited in the app. Seed data is in `app/utils/seed.ts`, from `pricebook/ESTIMATE-TEMPLATES-BUILD-SHEET.md`.
- **Data** lives in localStorage on each device. Use Settings > Download backup.

## Install on iPhone / iPad

Open the site in Safari > Share > Add to Home Screen.

## Later: HousecallPro

Put the API call in `server/api/` with the key in a Vercel env var, never in the client.
