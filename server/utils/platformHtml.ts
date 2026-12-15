import type { platformOverview } from './platformOverview'

// Standalone document. The route CSP is default-src 'none' with inline styles
// allowed, so this page cannot load the app stylesheet, scripts, or a font file.
// Colors match app/assets/tokens.css (light roles, and the dark roles under html.dark).
const PAGE_CSS = `
:root {
  color-scheme: light;
  --bg: #f5f7fa;
  --ink: #0f172a;
  --muted: #475467;
  --card: #ffffff;
  --line: #e4e8ee;
  --header: #1b3a5c;
  --on-header: #ffffff;
  --figure: #0a7a53;
  --hover: #f5f7fa;
  --ok-bg: #e6f6ef; --ok-ink: #075c3e;
  --info-bg: #eaf2fd; --info-ink: #123c6b;
  --warn-bg: #fef3dc; --warn-ink: #7a4b00; --warn-line: #f0d9a8;
  --muted-bg: #e9ecf1;
  --shadow: rgba(15, 23, 42, .18);
  --font: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg: #0a101e;
    --ink: #f1f5f9;
    --muted: #cad5e2;
    --card: #1a2540;
    --line: #33415f;
    --header: #1b3a5c;
    --on-header: #ffffff;
    --figure: #00d492;
    --hover: #26345a;
    --ok-bg: #002c22; --ok-ink: #a4f4cf;
    --info-bg: #162456; --info-ink: #bedbff;
    --warn-bg: #461901; --warn-ink: #fee685; --warn-line: #7b3306;
    --muted-bg: #26345a;
    --shadow: rgba(0, 0, 0, .55);
  }
}
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.5 var(--font); }
main { max-width: 1160px; margin: auto; padding: 24px 16px 48px; }
header { color: var(--muted); font-weight: 700; letter-spacing: .08em; }
h1 { margin: .2em 0 .6em; font-size: 1.75rem; line-height: 1.2; }
h2 { margin: 1.6em 0 .5em; font-size: 1.25rem; }
h3 { margin: 0 0 8px; font-size: .8rem; letter-spacing: .04em; color: var(--muted); }
p { color: var(--muted); }
a.action {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 44px; margin-top: 8px; padding: 0 18px;
  border-radius: 12px; background: var(--header); color: var(--on-header);
  font-weight: 700; text-decoration: none;
}
@media (prefers-color-scheme: dark) {
  a.action { background: #e8eef7; color: #0a101e; }
}
dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 0; }
@media (max-width: 719px) {
  dl div:last-child:nth-child(odd) { grid-column: 1 / -1; }
}
@media (min-width: 720px) {
  .overview { grid-template-columns: repeat(5, minmax(0, 1fr)); }
  dl { grid-template-columns: repeat(auto-fit, minmax(148px, 1fr)); }
}
dl div { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; min-width: 0; }
dt { color: var(--muted); }
dd { margin: 4px 0 0; font-size: 1.45rem; font-weight: 650; color: var(--figure); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.note { margin: 8px 0 0; font-size: .92rem; }
.attention { margin: 12px 0 0; color: var(--muted); font-weight: 650; font-variant-numeric: tabular-nums; }
.attention.hot {
  color: var(--warn-ink); background: var(--warn-bg); border: 1px solid var(--warn-line);
  border-radius: 12px; padding: 12px 16px;
}
.sheet { background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.cue { margin: 0; padding: 10px 14px; border-bottom: 1px solid var(--line); font-size: .875rem; }
.scroll {
  overflow-x: auto;
  background-image:
    linear-gradient(to right, var(--card), var(--card)),
    linear-gradient(to right, var(--card), var(--card)),
    linear-gradient(to right, var(--shadow), transparent),
    linear-gradient(to left, var(--shadow), transparent);
  background-position: left center, right center, left center, right center;
  background-repeat: no-repeat;
  background-size: 16px 100%, 16px 100%, 12px 100%, 12px 100%;
  background-attachment: local, local, scroll, scroll;
}
table { width: max-content; min-width: 100%; border-collapse: separate; border-spacing: 0; text-align: left; font-size: .92rem; font-variant-numeric: tabular-nums; }
td, th { padding: 12px 14px; border-bottom: 1px solid var(--line); vertical-align: top; background: var(--card); }
thead th { background: var(--header); color: var(--on-header); font-weight: 650; white-space: nowrap; }
.name, .email { white-space: normal; min-width: 8rem; }
.name span, .email span { display: block; max-width: 16rem; overflow-wrap: break-word; }
@media (max-width: 639px) {
  table { min-width: 0; }
  .name, .email { min-width: 0; padding-inline: 10px; }
  /* Reserve space for page gutters, cell padding and the scroll fade. */
  .name span, .email span {
    width: calc(50vw - 54px);
    overflow-wrap: anywhere;
  }
}
@media (max-width: 1199px) {
  .scroll { mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 28px), transparent); }
}
@media (min-width: 1200px) {
  .cue { display: none; }
}
.when, .trial, .sub { white-space: nowrap; }
.name { position: sticky; left: 0; z-index: 1; box-shadow: 1px 0 0 var(--line); }
thead .name { z-index: 2; background: var(--header); }
tbody tr:hover td, tbody tr:hover .name { background: var(--hover); }
.badge {
  display: inline-block; padding: 2px 8px; border-radius: 999px;
  background: var(--muted-bg); color: var(--muted); font-weight: 650; font-size: .8rem;
}
.badge.ok { background: var(--ok-bg); color: var(--ok-ink); }
.badge.info { background: var(--info-bg); color: var(--info-ink); }
.badge.warn { background: var(--warn-bg); color: var(--warn-ink); }
.comped { color: var(--muted); }
.empty { color: var(--muted); }
td.empty { padding: 20px 14px; }
`

const STATUS_LABEL: Record<string, string> = {
  active: 'Active',
  trialing: 'Trialing',
  past_due: 'Past due',
  canceled: 'Canceled',
  incomplete: 'Incomplete',
  incomplete_expired: 'Incomplete expired',
  unpaid: 'Unpaid',
  paused: 'Paused',
}

function escapeText(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const utcDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})

function formatDate(value: string | null) {
  if (!value) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  return utcDate.format(parsed)
}

function statusLabel(status: string) {
  if (status === 'None') return 'None'
  return STATUS_LABEL[status] ?? status.replaceAll('_', ' ').replace(/\b\p{L}/gu, letter => letter.toUpperCase())
}

function statusClass(status: string) {
  if (status === 'active') return ' ok'
  if (status === 'trialing') return ' info'
  if (status === 'past_due' || status === 'unpaid' || status === 'paused') return ' warn'
  return ''
}

function trialClass(trial: string) {
  if (trial === 'Active') return ' ok'
  return ''
}

function formatMoney(amount: number, currency: string) {
  const code = currency.toUpperCase()
  try {
    const format = new Intl.NumberFormat('en-US', {
      style: 'currency', currency: code, currencyDisplay: 'narrowSymbol',
    })
    const scale = 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2)
    return format.format(amount / scale)
  } catch {
    return `${(amount / 100).toFixed(2)} ${code}`
  }
}

function withBreaks(text: string) {
  return escapeText(text).replaceAll('.', '.<wbr>').replaceAll('@', '@<wbr>')
}

function metric(label: string, value: string | number) {
  return `<div><dt>${label}</dt><dd>${escapeText(String(value))}</dd></div>`
}

function documentPage(title: string, body: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeText(title)}</title>
<style>${PAGE_CSS}</style></head><body><main>
<header>SQUATCHFLOW / READ ONLY</header>
${body}
</main></body></html>`
}

export function platformStatusHtml(status: number) {
  if (status === 401) {
    return documentPage('Sign in · SquatchFlow', `<h1>Sign in to view this page</h1>
<p>This overview is only available after you sign in.</p>
<a class="action" href="/login">Sign in</a>`)
  }
  if (status === 403) {
    return documentPage('Access denied · SquatchFlow', `<h1>You don't have access</h1>
<p>This overview is limited to the platform owner.</p>
<a class="action" href="/">Back to SquatchFlow</a>`)
  }
  return documentPage('Unavailable · SquatchFlow', `<h1>Company data unavailable</h1>
<p>Reload this page to try again.</p>`)
}

type Snapshot = Awaited<ReturnType<typeof platformOverview>>

function revenueBlock(data: Snapshot) {
  if (data.stripeStatus === 'capped') {
    return '<p class="empty">Stripe history is larger than this page reads, so the totals are withheld.</p>'
  }
  const money = data.stripeStatus === 'ready' ? data.money : null
  if (!money) return '<p class="empty">Stripe data unavailable.</p>'
  const several = money.amounts.length > 1
  const cards = money.amounts.map(row => `<section class="money">
    ${several ? `<h3>${escapeText(row.currency.toUpperCase())}</h3>` : ''}
    <dl>${metric('Gross MRR', formatMoney(row.mrr, row.currency))}
    ${metric('Collected this month', formatMoney(row.month, row.currency))}
    ${metric('Collected all-time', formatMoney(row.all, row.currency))}</dl>
  </section>`).join('')
  const failedClass = money.failed > 0 ? 'attention hot' : 'attention'
  return `${cards || '<p class="empty">No subscription revenue recorded.</p>'}
    <p class="${failedClass}">Failed payments needing attention · ${money.failed}</p>
    <p class="note">Stripe · Active plans at list price. Gross paid invoices before refunds and fees. Dates in UTC.</p>`
}

export function dashboardHtml(data: Snapshot) {
  const rows = data.companies.map(company => {
    const owners = company.owners.join(', ') || '—'
    const label = statusLabel(company.subscription)
    return `<tr>
    <th scope="row" class="name" title="${escapeText(company.name)}"><span>${escapeText(company.name)}</span></th>
    <td class="email" title="${escapeText(owners)}"><span>${withBreaks(owners)}</span></td>
    <td class="when">${formatDate(company.joined)}</td>
    <td class="trial"><span class="badge${trialClass(company.trial)}">${escapeText(company.trial)}</span></td>
    <td class="when">${formatDate(company.trialEnd)}</td>
    <td class="sub"><span class="badge${statusClass(company.subscription)}">${escapeText(label)}</span>${company.comped ? ' <span class="comped">· Comped</span>' : ''}</td>
  </tr>`
  }).join('')
  const bodyRows = rows || '<tr><td class="empty" colspan="6">No companies yet.</td></tr>'
  const cue = rows
    ? '<p class="cue" id="col-cue">Scroll sideways to see every column. The company name stays visible.</p>'
    : ''
  return documentPage('Platform overview · SquatchFlow', `<h1>Platform overview</h1>
<dl class="overview">${metric('Companies', data.total)}${metric('New · 7 days', data.new7)}
${metric('New · 30 days', data.new30)}${metric('Active trials', data.trials)}
${metric('Paying companies', data.paying)}</dl>
<h2>Subscription revenue</h2>
${revenueBlock(data)}
<h2>Companies</h2>
<section class="sheet" aria-label="Company list">
${cue}
<div class="scroll" tabindex="0"${rows ? ' aria-describedby="col-cue"' : ''}><table><thead><tr>
<th class="name">Company</th><th>Owner email</th><th>Joined (UTC)</th><th>Trial</th><th>Trial end (UTC)</th><th>Subscription</th>
</tr></thead><tbody>${bodyRows}</tbody></table></div>
</section>`)
}
