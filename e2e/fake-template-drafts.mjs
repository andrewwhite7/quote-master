// Stand-in for the draft-template model. The e2e server points
// TEMPLATE_DRAFTS_API_BASE here. It never calls OpenAI. The reply uses item
// ids from the request and invents a price on purpose, so the app can prove
// it throws that price away.
import http from 'node:http'

const port = Number(process.env.FAKE_DRAFTS_PORT || 3458)

function briefFrom(body) {
  const user = body?.messages?.find(message => message.role === 'user')?.content
  if (typeof user !== 'string') return { items: [], jobs: [] }
  return JSON.parse(user)
}

function proposal(brief) {
  const items = Array.isArray(brief.items) ? brief.items : []
  const springs = items.filter(item => /spring/i.test(item?.name ?? ''))
  const roller = items.find(item => /roller/i.test(item?.name ?? ''))
  const drafts = []
  if (springs.length) {
    drafts.push({
      name: 'Fake spring package',
      category: 'Springs',
      note: 'Three spring options plus a roller add-on',
      options: springs.map((item, index) => ({
        tier: ['Good', 'Better', 'Best'][index] || `Option ${index + 1}`,
        name: item.name,
        itemIds: [item.id],
        price: 1,
      })),
      addOnIds: roller ? [roller.id] : [],
      evidenceItemIds: springs.map(item => item.id).concat(roller ? [roller.id] : []),
      evidenceJobIds: (brief.jobs ?? []).map(job => job.id),
    })
    drafts.push({
      name: 'Fake discard me',
      category: 'Springs',
      note: 'A second draft to discard',
      options: [{ tier: 'Good', name: springs[0].name, itemIds: [springs[0].id], price: 99999 }],
      addOnIds: [],
      evidenceItemIds: [springs[0].id],
      evidenceJobIds: [],
    })
  }
  drafts.push({
    name: 'Invented package',
    category: 'Nope',
    note: 'not a real item',
    options: [{ tier: 'Good', name: 'Invented', itemIds: ['not-a-real-item'], price: 1 }],
    addOnIds: ['also-fake'],
    evidenceItemIds: ['not-a-real-item'],
    evidenceJobIds: ['job-from-nowhere'],
  })
  return drafts
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/__health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('ok')
    return
  }
  if (req.method !== 'POST' || !req.url?.includes('/v1/chat/completions')) {
    res.writeHead(404)
    res.end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  let drafts = []
  try {
    drafts = proposal(briefFrom(JSON.parse(Buffer.concat(chunks).toString() || '{}')))
  } catch {
    drafts = []
  }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ drafts }) } }],
    usage: { prompt_tokens: 120, completion_tokens: 40 },
  }))
})

server.listen(port, '127.0.0.1')
