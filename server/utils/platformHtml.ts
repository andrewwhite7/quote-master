import type { platformOverview } from './platformOverview'

function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function date(value: string | null) {
  return value ? new Date(value).toISOString().slice(0, 10) : '—'
}

function metric(label: string, value: string | number) {
  return `<div><dt>${label}</dt><dd>${escapeText(String(value))}</dd></div>`
}

export function dashboardHtml(data: Awaited<ReturnType<typeof platformOverview>>) {
  const money = data.money
  const revenue = money?.amounts.map(row => {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: row.currency, currencyDisplay: 'code' })
    const scale = 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2)
    return `<dl>${metric('Gross MRR', format.format(row.mrr / scale))}
      ${metric('Collected this month', format.format(row.month / scale))}
      ${metric('Collected all-time', format.format(row.all / scale))}</dl>`
  }).join('')
  const rows = data.companies.map(company => `<tr>
    <th scope="row">${escapeText(company.name)}</th>
    <td>${escapeText(company.owners.join(', ') || '—')}</td>
    <td>${date(company.joined)}</td><td>${company.trial}</td>
    <td>${date(company.trialEnd)}</td>
    <td>${escapeText(company.subscription)}${company.comped ? ' · Comped' : ''}</td>
  </tr>`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Platform overview · SquatchFlow</title>
<style>
body{margin:0;background:#f3f6f5;color:#132f30;font:16px/1.5 system-ui}
main{max-width:1160px;margin:auto;padding:4vw}
header,dt,p{color:#466263}header{font-weight:700;letter-spacing:.08em}
h1{margin:.2em 0}h2{margin:1.5em 0 .4em;font-size:1.25rem}
dl{display:flex;flex-wrap:wrap;gap:12px}
dl div,section{background:white;border:1px solid #d9e4e1;border-radius:12px}
dl div{flex:1 1 145px;padding:16px}dd{margin:4px 0 0;font-size:1.55rem;font-weight:650;color:#006454}
section{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;font-size:.92rem}
td,th{padding:14px;white-space:nowrap;border-bottom:1px solid #e6edeb}
thead{background:#173f40;color:white}tbody tr:hover{background:#effaf7}
</style></head><body><main>
<header>SQUATCHFLOW / READ ONLY</header><h1>Platform overview</h1>
<dl>${metric('Companies', data.total)}${metric('New · 7 days', data.new7)}
${metric('New · 30 days', data.new30)}${metric('Active trials', data.trials)}
${metric('Paying companies', data.paying)}</dl>
<h2>Subscription revenue</h2>
${money ? (revenue || '<p>No subscription revenue recorded.</p>') +
  `<strong>Failed payments needing attention · ${money.failed}</strong>
  <p>Stripe · Active plans at list price. Gross paid invoices before refunds and fees. Dates in UTC.</p>`
  : '<p>Stripe data unavailable.</p>'}
<h2>Companies</h2>
<section aria-label="Company list" tabindex="0"><table><thead><tr>
<th>Company</th><th>Owner email</th><th>Joined</th><th>Trial</th><th>Trial end</th><th>Subscription</th>
</tr></thead><tbody>${rows}</tbody></table></section>
</main></body></html>`
}
