// Fictional QA fixtures only. No catalog, template or customer imports.
import { summitId, summitTech } from '../shared/utils/summit.mjs'
const owner = 'Morgan Reed'
const residents = [
  ['Elena Brooks', '142 Juniper Way'],
  ['Miles Chen', '36 Aspen Court'],
  ['Avery Patel', '810 Timber Lane'],
  ['Sofia Rivera', '207 Fern Circle'],
  ['Julian Ellis', '55 Granite Trail'],
  ['Naomi Pierce', '601 Willow Bend'],
  ['Theo Park', '72 Orchard Walk'],
  ['Isla Bennett', '419 Birch Loop'],
]

function packages(name, price, springs) {
  return ['Good', 'Better', 'Best'].map((tier, i) => {
    const items = [{ id: 'service', name: springs ? 'Matched torsion spring pair' : name, qty: 1, price }]
    const features = springs ? ['Matched torsion spring pair', 'Door balance and safety check'] : [name, 'Travel and safety check']
    if (i) {
      const upgrade = springs ? 'Quiet nylon roller set' : 'Full door tune-up'
      items.push({ id: 'upgrade', name: upgrade, qty: 1, price: 150 })
      features.push(upgrade)
    }
    if (i === 2) {
      const extra = springs ? 'High-cycle spring upgrade' : 'New perimeter seals'
      items.push({ id: 'extra', name: extra, qty: 1, price: 200 })
      features.push(extra)
    }
    return {
      id: tier.toLowerCase(), tier, items, features,
      name: springs ? ['Spring replacement', 'Quiet glide', 'High-cycle protection'][i] : ['Essential', 'Complete', 'All-season'][i],
      tagline: springs ? ['Restore smooth lifting', 'Soften every opening', 'Built for frequent use'][i] : name,
      badge: i === 1 ? 'Recommended' : '', warranty: [1, 3, 5][i] + '-year warranty',
    }
  })
}

export function summitDemo(today) {
  // Calendar arithmetic independent of the operator's machine and DST.
  const at = (offset, hour = 16) => {
    const d = new Date(today + 'T00:00:00Z')
    d.setUTCDate(d.getUTCDate() + offset)
    d.setUTCHours(hour)
    return d.toISOString()
  }
  const customers = residents.map(([name, street], i) => ({
    id: 'summit-c' + i, name, address: street + ', Pinehaven, CO 80400',
    phone: '720-555-010' + i, email: name.toLowerCase().replace(' ', '.') + '@example.com',
    notes: '', createdAt: at(-45 + i),
  }))
  const quotes = [
    ['Spring replacement & rollers', 'sent', 495],
    ['Belt-drive opener installation', 'approved', 745],
    ['Cable and drum replacement', 'approved', 425],
    ['Insulated door installation', 'approved', 2250],
    ['Weather seal replacement', 'sent', 275],
    ['Carriage door installation', 'sent', 2450],
    ['Smart opener installation', 'draft', 695],
    ['Panel replacement', 'declined', 625],
  ].map(([title, status, price], i) => {
    const { id: customerId, name, address, phone, email } = customers[i]
    const options = packages(title, price, !i)
    const chosen = options[[0, 1, 0, 2][i]]
    const updatedAt = at(-Math.min(i, Number(today.slice(-2)) - 1), 15)
    return {
      id: 'summit-q' + i, number: 1208 - i, title, status, customerId, customer: { name, address, phone, email },
      createdAt: at(-i - 1), updatedAt, options, addOns: [], note: '', showItems: false,
      lastSentAt: status === 'draft' ? undefined : updatedAt,
      declinedAt: status === 'declined' ? updatedAt : undefined,
      approval: status === 'approved' ? {
        at: updatedAt, via: 'owner', markedBy: owner, signedName: name, optionId: chosen.id,
        total: chosen.items.reduce((sum, item) => sum + item.price, 0), addOnIds: [],
      } : undefined,
    }
  })
  const jobs = [0, 0, 1, -2, -1].map((day, i) => {
    const q = quotes[i + 1]
    const done = i >= 3
    const description = done ? ['Double door installation', 'Insulated steel door & opener'][i - 3] : q.title
    return {
      id: 'summit-j' + i, status: done ? (i === 3 ? 'paid' : 'invoiced') : 'scheduled',
      createdAt: done ? at(-8) : q.updatedAt, updatedAt: done ? at(day, 20) : q.updatedAt,
      customer: q.customer, customerId: q.customerId, serviceAddress: q.customer.address, description,
      scheduledDate: at(day).slice(0, 10), arrivalWindow: i % 2 ? '1–3 PM' : '8–10 AM',
      assigneeName: owner, assigneeId: '', quoteId: done ? undefined : q.id,
      invoiceId: done ? 'summit-i' + i : undefined, completedAt: done ? at(day, 20) : undefined,
      items: done ? [{ id: 'door', name: description, qty: 1, price: i === 3 ? 3250 : 2850 },
        { id: 'haul', name: 'Removal and recycling', qty: 1, price: 150 }]
        : q.options.find(o => o.id === q.approval.optionId).items,
    }
  })
  const invoices = jobs.slice(3).map((job, i) => ({
    id: job.invoiceId, number: 1081 + i, jobId: job.id, createdAt: job.completedAt, updatedAt: at(0, 14),
    customer: job.customer, customerId: job.customerId, serviceAddress: job.serviceAddress,
    description: job.description, items: job.items, total: job.items.reduce((n, item) => n + item.price, 0),
    status: i ? 'partial' : 'paid',
    payments: i ? [
      { id: 'initial', amount: 1000, method: 'check', by: owner, at: at(-1, 21) },
      { id: 'second', amount: 800, method: 'card', by: owner, at: at(0, 14) },
    ] : [{ id: 'full', amount: 3400, method: 'card', by: owner, at: at(0, 13) }],
  }))
  // Closed work from the previous full month, in report_quote_facts format.
  // Keep it out of the live quote list and approval-to-job trigger.
  const previous = new Date(today.slice(0, 7) + '-01T12:00:00Z')
  previous.setUTCMonth(previous.getUTCMonth() - 1)
  const summitHistory = Array.from({ length: 40 }, (_, i) => {
    previous.setUTCDate(1 + i % 26)
    const sent = previous.toISOString()
    const sold = i % 5 < 3
    const tier = i % 10 === 0 ? 'Good' : i % 15 === 1 ? 'Best' : 'Better'
    return {
      id: 'closed-' + i, status: sold ? 'approved' : 'declined', first_sent_at: sent,
      declined_at: sold ? null : sent, approved_at: sold ? sent : null,
      approval_total: sold ? { Good: 625, Better: 850, Best: 1150 }[tier] : null,
      option_id: tier, options: [{ id: tier, tier }],
    }
  })
  const settings = {
    businessName: 'Summit Garage Doors', phone: '720-555-0190', email: 'hello@summit.example.com',
    website: 'summit.example.com', preparedBy: owner, validDays: 30, presentOrder: 'low-high',
    terms: 'Installation and cleanup included. Balance due on completion.', closedDays: [],
    onboardedAt: at(-45), onboarding: { finished: true, step: 1 }, checklistDismissed: true, summitSeedDate: today, summitHistory,
  }
  // Jobs must precede quotes so auto_job_for_approval finds the scheduled job.
  return { settings, customers, jobs, quotes, invoices }
}

export function summitSql(env, today) {
  const email = env.QA_LOGIN_EMAIL.trim().toLowerCase()
  const [local, domain] = email.split('@')
  const tech = env.QA_LOGIN_TECH_EMAIL?.trim().toLowerCase() || local.split('+')[0] + '+tech@' + domain
  if (tech === email || ![email, tech].every(s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))) throw Error('Check QA addresses')
  const { settings, ...tables } = summitDemo(today)
  const literal = s => {
    if (s.includes('$seed$')) throw Error('Unexpected SQL delimiter')
    return "'" + s.replaceAll("'", "''") + "'"
  }
  const inserts = Object.entries(tables).map(([table, rows]) => {
    const numbered = ['quotes', 'invoices'].includes(table)
    return `insert into public.${table}(org_id,id,data${numbered ? ',number' : ''})
      select target, row_data->>'id', ${table === 'jobs' ? "jsonb_set(row_data,'{assigneeId}',to_jsonb(uid))" : 'row_data'}${numbered ? ",(row_data->>'number')::int" : ''}
      from jsonb_array_elements(${literal(JSON.stringify(rows))}::jsonb) row_data
      on conflict (org_id,id) do update set data=excluded.data, deleted=false;`
  }).join('\n')
  return `
  begin;
  set local standard_conforming_strings = on;
  do $seed$
  declare
    target constant uuid := '${summitId}';
    cfg constant jsonb := ${literal(JSON.stringify(settings))};
    login constant text := ${literal(email)};
    technician constant text := ${literal(tech)};
    source uuid;
    uid uuid;
  begin
    lock table public.members in share row exclusive mode;
    select m.org_id, m.user_id into strict source, uid
      from public.members m join auth.users u on u.id=m.user_id
      join public.organizations o on o.id=m.org_id
      where m.email=login and lower(u.email)=login and m.active and m.role='owner'
        and o.qa_sandbox and (o.id=target or o.name='QA Sandbox (test data)');
    if exists (select from public.members m join auth.users u on u.id=m.user_id
      where (lower(m.email) in (login,technician) or lower(u.email) in (login,technician))
      and (m.org_id=source and (m.user_id=uid or
        (m.email=technician and lower(u.email)=technician and m.role='tech' and m.active))) is not true)
    then raise exception 'Unexpected QA membership'; end if;

    insert into public.organizations(id,name,qa_sandbox,settings)
      values(target,cfg->>'businessName',true,cfg)
      on conflict(id) do update set settings=excluded.settings
      where organizations.qa_sandbox and organizations.name=excluded.name
        and organizations.settings ? 'summitSeedDate';
    if not found then raise exception 'Not the Summit QA sandbox'; end if;

    ${inserts}
    update public.job_assignment_alerts set status='skipped'
      where org_id=target and status='pending' and job_id in ('summit-j0','summit-j1','summit-j2','summit-j3','summit-j4');
    update public.members set org_id=target,
      display_name=case when user_id=uid then cfg->>'preparedBy' else ${literal(summitTech)} end
      where org_id=source and email in (login,technician);
  end
  $seed$;
  commit;`
}
