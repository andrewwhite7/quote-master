import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  MARKER,
  PROJECT_ID,
  REPO,
  SIGNATURE,
  SLOTS,
  TEAM_SLUG,
  classifyDeployment,
  isProjectPreviewHost,
  parseSlots,
  publicReason,
  redact,
  renderComment,
  run,
} from './qa-alias.mjs'

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const TOKEN = 'vercel-token-super-secret-value'
const GH = 'gh-token-super-secret-value'

function pr({ number, sha, labels, head = REPO, base = REPO }) {
  return {
    number,
    state: 'open',
    labels: labels.map((name) => ({ name })),
    head: { sha, repo: { full_name: head } },
    base: { repo: { full_name: base } },
  }
}

function deployment(overrides = {}) {
  const id = overrides.id || 'dpl_Ready123'
  const sha = overrides.sha || SHA_A
  return {
    id,
    uid: id,
    name: 'quote-master',
    url: `quote-master-${id.slice(4).toLowerCase()}-${TEAM_SLUG}.vercel.app`,
    readyState: 'READY',
    target: null,
    projectId: PROJECT_ID,
    meta: {
      githubCommitSha: sha,
      githubOrg: 'andrewwhite7',
      githubRepo: 'quote-master',
    },
    ...overrides,
    id,
    uid: overrides.uid || id,
  }
}

function harness(seed = {}) {
  const state = {
    pulls: [],
    comments: [],
    nextComment: 1,
    labels: new Set(),
    deployments: [],
    githubDeployments: [],
    aliases: [],
    projectStatus: 200,
    project: {
      id: PROJECT_ID,
      name: 'quote-master',
      link: { org: 'andrewwhite7', repo: 'quote-master' },
    },
    aliasResult: null,
    logs: [],
    calls: [],
    ...seed,
  }
  let time = 0
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET'
    const target = new URL(url)
    const body = init.body ? JSON.parse(init.body) : null
    state.calls.push({ method, href: target.href, body })
    assert.equal(target.href.includes(TOKEN), false)
    assert.equal(target.href.includes(GH), false)
    const header = init.headers?.Authorization || ''
    assert.equal(header.includes('null'), false)

    if (target.hostname === 'api.github.com') return github(target, method, body)
    if (target.hostname === 'api.vercel.com') return vercel(target, method, body)
    throw new Error(`Unexpected host ${target.hostname}`)
  }

  function github(target, method, body) {
    const path = target.pathname
    if (method === 'POST' && path === `/repos/${REPO}/labels`) {
      if (state.labels.has(body.name)) return json(422, { message: 'already_exists' })
      state.labels.add(body.name)
      return json(201, body)
    }
    if (method === 'GET' && path === `/repos/${REPO}/pulls`) {
      return json(200, state.pulls)
    }
    const pull = path.match(new RegExp(`^/repos/${REPO}/pulls/(\\d+)$`))
    if (method === 'GET' && pull) {
      const found = state.pulls.find((item) => String(item.number) === pull[1])
      if (!found) return json(404, { message: 'not found' })
      return json(200, found)
    }
    const remove = path.match(new RegExp(`^/repos/${REPO}/issues/(\\d+)/labels/(.+)$`))
    if (method === 'DELETE' && remove) {
      const found = state.pulls.find((item) => String(item.number) === remove[1])
      const name = decodeURIComponent(remove[2])
      if (found) found.labels = found.labels.filter((label) => label.name !== name)
      return json(200, [])
    }
    const listComments = path.match(new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`))
    if (method === 'GET' && listComments) {
      return json(200, state.comments.filter((comment) => String(comment.number) === listComments[1]))
    }
    const issueComments = path.match(new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`))
    if (method === 'POST' && issueComments) {
      const comment = { id: state.nextComment, number: Number(issueComments[1]), body: body.body }
      state.nextComment += 1
      state.comments.push(comment)
      return json(201, comment)
    }
    const patch = path.match(/^\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/)
    if (method === 'PATCH' && patch) {
      const comment = state.comments.find((item) => String(item.id) === patch[1])
      comment.body = body.body
      return json(200, comment)
    }
    if (method === 'GET' && path === `/repos/${REPO}/deployments`) {
      const sha = target.searchParams.get('sha')
      return json(200, state.githubDeployments.filter((item) => item.sha === sha))
    }
    const statuses = path.match(new RegExp(`^/repos/${REPO}/deployments/(\\d+)/statuses$`))
    if (method === 'GET' && statuses) {
      const found = state.githubDeployments.find((item) => String(item.id) === statuses[1])
      return json(200, found?.statuses || [])
    }
    throw new Error(`Unexpected GitHub ${method} ${path}`)
  }

  function vercel(target, method, body) {
    assert.equal(target.searchParams.get('slug'), TEAM_SLUG)
    if (method === 'GET' && target.pathname === `/v9/projects/${PROJECT_ID}`) {
      return json(state.projectStatus, state.project)
    }
    if (method === 'GET' && target.pathname === '/v7/deployments') {
      assert.equal(target.searchParams.get('projectId'), PROJECT_ID)
      const sha = target.searchParams.get('sha')
      const items = state.deployments.filter((item) => (item.meta?.githubCommitSha || item.sha) === sha)
      return json(200, { deployments: items })
    }
    if (method === 'GET' && target.pathname.startsWith('/v13/deployments/')) {
      const key = decodeURIComponent(target.pathname.split('/').pop())
      const found = state.deployments.find((item) => item.id === key || item.uid === key || item.url === key)
      if (!found) return json(404, { error: { message: 'not found' } })
      return json(200, found)
    }
    const alias = target.pathname.match(/^\/v2\/deployments\/([^/]+)\/aliases$/)
    if (method === 'POST' && alias) {
      state.aliases.push({ id: alias[1], body })
      if (state.aliasResult) return json(state.aliasResult.status, state.aliasResult.body)
      return json(200, { alias: body.alias, uid: 'alias_1' })
    }
    throw new Error(`Unexpected Vercel ${method} ${target.pathname}`)
  }

  return {
    state,
    deps: {
      fetch,
      now: () => time,
      sleep: async (ms) => {
        time += ms
        if (state.onSleep) await state.onSleep(time)
      },
      log: (line) => state.logs.push(line),
      intervalMs: 10,
      buildMs: 50,
      readyMs: 30,
    },
  }
}

function json(status, body) {
  return { status, async text() { return JSON.stringify(body) } }
}

function baseEnv(extra) {
  return {
    GITHUB_REPOSITORY: REPO,
    VERCEL_TOKEN: TOKEN,
    GH_TOKEN: GH,
    ...extra,
  }
}

function commentFor(state, number) {
  return state.comments.filter((comment) => comment.number === number).map((comment) => comment.body).join('\n')
}

function assertClean(state) {
  const blob = `${state.logs.join('\n')}\n${state.comments.map((comment) => comment.body).join('\n')}`
  assert.equal(blob.includes(TOKEN), false)
  assert.equal(blob.includes(GH), false)
}

test('preview host allowlist rejects other vercel.app names', () => {
  assert.equal(isProjectPreviewHost(`quote-master-abc-${TEAM_SLUG}.vercel.app`), true)
  assert.equal(isProjectPreviewHost('quote-master.vercel.app'), true)
  assert.equal(isProjectPreviewHost('quote-master.attacker.vercel.app'), false)
  assert.equal(isProjectPreviewHost('quote-master-abc.vercel.app'), false)
  assert.equal(isProjectPreviewHost('qa.squatchflow.com'), false)
  assert.equal(isProjectPreviewHost('evil.com/.vercel.app'), false)
})

test('classifyDeployment accepts only a READY preview of this project and commit', () => {
  const good = deployment()
  assert.equal(classifyDeployment(good, { sha: SHA_A }).ok, true)
  assert.equal(classifyDeployment({ ...good, target: 'production' }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment({ ...good, projectId: 'prj_other' }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment({ ...good, name: 'other' }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment(good, { sha: SHA_B }).ok, false)
  assert.equal(classifyDeployment({ ...good, meta: { ...good.meta, githubOrg: 'someone' } }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment({ ...good, url: 'quote-master.attacker.vercel.app' }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment({ ...good, id: 'not-a-deployment', uid: 'not-a-deployment' }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment({ ...good, readyState: 'BUILDING' }, { sha: SHA_A }).pending, true)
  assert.equal(classifyDeployment({ ...good, meta: { ...good.meta, githubCommitRef: 'dev' } }, { sha: SHA_A }).ok, false)
  assert.equal(classifyDeployment({ ...good, meta: { ...good.meta, githubCommitRef: 'main' } }, { sha: SHA_A }).ok, false)
})

test('a comment keeps the other slot when one slot is updated', () => {
  const slots = parseSlots([
    MARKER,
    `<!-- slot=qa2 host=qa2.squatchflow.com sha=${SHA_B} deployment=dpl_Other123 -->`,
    SIGNATURE,
  ].join('\n'))
  slots.set('qa', { slot: 'qa', host: SLOTS['qa-slot:qa'], sha: SHA_A, deploymentId: 'dpl_Ready123', ok: true })
  const body = renderComment(slots, [TOKEN])
  assert.equal(body.includes(TOKEN), false)
  assert.match(body, new RegExp(`https://qa.squatchflow.com serves \`${SHA_A}\``))
  assert.match(body, new RegExp(`https://qa2.squatchflow.com serves \`${SHA_B}\``))
  assert.equal(body.trim().endsWith(SIGNATURE), true)
  const leaked = renderComment(new Map([['qa', {
    slot: 'qa',
    host: SLOTS['qa-slot:qa'],
    ok: false,
    reason: `failed ${TOKEN}\n<!-- injected -->`,
  }]]), [TOKEN])
  assert.equal(leaked.includes(TOKEN), false)
  assert.equal(leaked.includes('<!-- injected'), false)
  assert.match(leaked, /\[redacted\]/)
})

test('labeled claim aliases the preview and takes the slot from the other pull request', async () => {
  const ready = deployment()
  const { state, deps } = harness({
    pulls: [
      pr({ number: 10, sha: SHA_B, labels: ['qa-slot:qa'] }),
      pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa', 'type:qa'] }),
    ],
    deployments: [ready],
    comments: [{
      id: 1,
      number: 10,
      body: renderComment(new Map([['qa', {
        slot: 'qa',
        host: 'qa.squatchflow.com',
        sha: SHA_B,
        deploymentId: 'dpl_Old12345',
        ok: true,
      }]])),
    }],
  })
  state.nextComment = 2
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  assert.deepEqual(state.aliases, [{ id: ready.id, body: { alias: 'qa.squatchflow.com' } }])
  assert.equal(state.pulls[0].labels.some((label) => label.name === 'qa-slot:qa'), false)
  assert.equal(state.pulls[1].labels.some((label) => label.name === 'qa-slot:qa'), true)
  assert.match(commentFor(state, 11), new RegExp(`https://qa.squatchflow.com serves \`${SHA_A}\``))
  assert.match(commentFor(state, 11), new RegExp(SIGNATURE))
  assert.match(commentFor(state, 10), /moved to #11/)
  assert.equal(commentFor(state, 10).includes(`serves \`${SHA_B}\``), false)
  assert.equal(state.labels.has('qa-slot:qa2'), true)
  assertClean(state)
})

test('a fork pull request is ignored before any API call', async () => {
  const { state, deps } = harness()
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '4',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: 'someone/quote-master',
    BASE_REPO: REPO,
  }), deps)
  assert.equal(state.calls.length, 0)
  assert.equal(state.aliases.length, 0)
})

test('synchronize re-aliases both slots on the current head', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa2', 'qa-slot:qa'] })],
    deployments: [
      deployment({ id: 'dpl_Ready123', sha: SHA_A }),
      deployment({ id: 'dpl_Ready456', sha: SHA_A }),
    ],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'synchronize',
    PR_NUMBER: '11',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  const hosts = state.aliases.map((alias) => alias.body.alias).sort()
  assert.deepEqual(hosts, ['qa.squatchflow.com', 'qa2.squatchflow.com'])
  const body = commentFor(state, 11)
  assert.match(body, /qa\.squatchflow\.com serves/)
  assert.match(body, /qa2\.squatchflow\.com serves/)
  assert.equal(state.comments.length, 1)
  assertClean(state)
})

test('a new push is followed until its preview is READY', async () => {
  const later = deployment({ id: 'dpl_Later123', sha: SHA_B })
  const pull = pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })
  const { state, deps } = harness({
    pulls: [pull],
    deployments: [deployment({ id: 'dpl_Build123', sha: SHA_A, readyState: 'BUILDING' })],
  })
  state.onSleep = () => {
    pull.head.sha = SHA_B
    state.deployments = [later]
  }
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  assert.deepEqual(state.aliases.map((alias) => alias.id), [later.id])
  assert.match(commentFor(state, 11), new RegExp(SHA_B))
})

test('deployment_status success re-aliases the labeled pull request', async () => {
  const ready = deployment()
  const { state, deps } = harness({
    pulls: [
      pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] }),
      pr({ number: 12, sha: SHA_A, labels: ['qa-slot:qa'], head: 'stranger/quote-master' }),
    ],
    deployments: [ready],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'deployment_status',
    DEPLOYMENT_STATE: 'success',
    DEPLOYMENT_ENVIRONMENT: 'Preview',
    DEPLOYMENT_SHA: SHA_A,
    DEPLOYMENT_REPO_URL: `https://api.github.com/repos/${REPO}`,
  }), deps)
  assert.equal(state.aliases.length, 1)
  assert.equal(state.aliases[0].body.alias, 'qa.squatchflow.com')
  assert.equal(state.pulls[1].labels.some((label) => label.name === 'qa-slot:qa'), false)
  assertClean(state)
})

test('a production deployment status does not alias', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [deployment({ target: 'production' })],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'deployment_status',
    DEPLOYMENT_STATE: 'success',
    DEPLOYMENT_ENVIRONMENT: 'Production',
    DEPLOYMENT_SHA: SHA_A,
  }), deps)
  assert.equal(state.calls.length, 0)
  assert.equal(state.aliases.length, 0)
})

test('a Vercel commit status aliases, and a different status does not', async () => {
  const ready = deployment()
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa2'] })],
    deployments: [ready],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'status',
    STATUS_STATE: 'success',
    STATUS_CONTEXT: 'Vercel',
    STATUS_SHA: SHA_A,
  }), deps)
  assert.deepEqual(state.aliases.map((alias) => alias.body.alias), ['qa2.squatchflow.com'])

  const quiet = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa2'] })],
    deployments: [ready],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'status',
    STATUS_STATE: 'success',
    STATUS_CONTEXT: 'ci',
    STATUS_SHA: SHA_A,
  }), quiet.deps)
  assert.equal(quiet.state.aliases.length, 0)
  assert.equal(quiet.state.calls.length, 0)
})

test('a status for a commit nobody claimed does not call Vercel', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_B, labels: [] })],
    deployments: [deployment()],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'status',
    STATUS_STATE: 'success',
    STATUS_CONTEXT: 'Vercel',
    STATUS_SHA: SHA_A,
  }), deps)
  assert.equal(state.aliases.length, 0)
  assert.equal(state.calls.some((call) => call.href.includes('vercel.com')), false)
})

test('a status for a dev deploy restores a slot still held by an open pull request', async () => {
  const preview = deployment({ id: 'dpl_Preview1', sha: SHA_B })
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_B, labels: ['qa-slot:qa'] })],
    deployments: [preview, deployment({ id: 'dpl_DevBuild', sha: SHA_A })],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'status',
    STATUS_STATE: 'success',
    STATUS_CONTEXT: 'Vercel',
    STATUS_SHA: SHA_A,
  }), deps)
  assert.deepEqual(state.aliases, [{ id: preview.id, body: { alias: 'qa.squatchflow.com' } }])
})

test('status does not follow a newer head', async () => {
  const pull = pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })
  const { state, deps } = harness({
    pulls: [pull],
    deployments: [deployment({ readyState: 'BUILDING' })],
  })
  state.onSleep = () => {
    pull.head.sha = SHA_B
    state.deployments = [deployment({ id: 'dpl_Later123', sha: SHA_B })]
  }
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'status',
    STATUS_STATE: 'success',
    STATUS_CONTEXT: 'Vercel',
    STATUS_SHA: SHA_A,
  }), deps)
  assert.equal(state.aliases.length, 0)
  assert.equal(commentFor(state, 11), '')
})

test('an already-assigned alias is success, and a foreign alias is not', async () => {
  const ready = deployment()
  const first = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [ready],
    aliasResult: { status: 409, body: { error: { message: 'The provided alias is already assigned to the given deployment' } } },
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), first.deps)
  assert.match(commentFor(first.state, 11), new RegExp(`serves \`${SHA_A}\``))

  const second = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [ready],
    aliasResult: { status: 200, body: { alias: 'app.squatchflow.com' } },
  })
  await assert.rejects(() => run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), second.deps))
  assert.match(commentFor(second.state, 11), /was not updated/)
  assert.equal(commentFor(second.state, 11).includes('serves `'), false)
})

test('a certificate that is not ready is retried', async () => {
  const ready = deployment()
  let attempts = 0
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [ready],
  })
  state.aliasResult = { status: 400, body: { error: { message: 'The cert for the provided alias is not ready' } } }
  const original = deps.fetch
  deps.fetch = async (url, init) => {
    const target = new URL(url)
    if (target.pathname.endsWith('/aliases')) {
      attempts += 1
      if (attempts >= 2) state.aliasResult = null
    }
    return original(url, init)
  }
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  assert.equal(attempts >= 2, true)
  assert.match(commentFor(state, 11), new RegExp(`serves \`${SHA_A}\``))
})

test('a failed preview is not aliased, and the token in an error is redacted', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [deployment({ readyState: 'ERROR' })],
  })
  await assert.rejects(() => run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps), /failed/)
  assert.equal(state.aliases.length, 0)
  assert.match(commentFor(state, 11), /was not updated/)

  const leaked = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [deployment()],
    aliasResult: { status: 403, body: { error: { message: `denied ${TOKEN}` } } },
  })
  await assert.rejects(() => run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), leaked.deps))
  assertClean(leaked.state)
  assert.match(commentFor(leaked.state, 11), /\[redacted\]/)
})

test('production and wrong-project deployments are not aliased', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [
      deployment({ id: 'dpl_Prod1234', target: 'production' }),
      deployment({ id: 'dpl_Other999', projectId: 'prj_other', name: 'other' }),
    ],
  })
  await assert.rejects(() => run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps))
  assert.equal(state.aliases.length, 0)
  assert.equal(state.calls.some((call) => call.href.includes('/v13/deployments/dpl_Prod1234')), false)
})

test('a GitHub preview URL is used only after Vercel confirms the deployment', async () => {
  const ready = deployment({ id: 'dpl_FromGit1' })
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    deployments: [],
    githubDeployments: [{
      id: 44,
      sha: SHA_A,
      environment: 'Preview',
      statuses: [
        { state: 'success', environment_url: 'https://evil.example/preview' },
        { state: 'success', environment_url: `https://${ready.url}` },
      ],
    }],
  })
  state.deployments = [ready]
  const originalFilter = state.deployments
  state.deployments = originalFilter
  const fetch = deps.fetch
  deps.fetch = async (url, init) => {
    const target = new URL(url)
    if (target.pathname === '/v7/deployments') {
      return json(200, { deployments: [] })
    }
    return fetch(url, init)
  }
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  assert.deepEqual(state.aliases.map((alias) => alias.id), [ready.id])
  assert.equal(state.aliases[0].body.alias, 'qa.squatchflow.com')
})

test('an unconfirmed GitHub URL is never aliased', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] })],
    githubDeployments: [{
      id: 44,
      sha: SHA_A,
      environment: 'Preview',
      statuses: [{ state: 'success', environment_url: 'https://quote-master.attacker.vercel.app' }],
    }],
  })
  deps.buildMs = 0
  await assert.rejects(() => run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps))
  assert.equal(state.aliases.length, 0)
})

test('a project that is not quote-master is refused before the slot is taken', async () => {
  const { state, deps } = harness({
    pulls: [
      pr({ number: 10, sha: SHA_B, labels: ['qa-slot:qa'] }),
      pr({ number: 11, sha: SHA_A, labels: ['qa-slot:qa'] }),
    ],
    deployments: [deployment()],
    project: { id: PROJECT_ID, name: 'quote-master', link: { org: 'other', repo: 'quote-master' } },
  })
  await assert.rejects(() => run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'labeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps))
  assert.equal(state.pulls[0].labels.some((label) => label.name === 'qa-slot:qa'), true)
  assert.equal(state.aliases.length, 0)
})

test('workflow_dispatch only creates labels', async () => {
  const { state, deps } = harness()
  await run(baseEnv({ GITHUB_EVENT_NAME: 'workflow_dispatch' }), deps)
  assert.equal(state.labels.has('qa-slot:qa'), true)
  assert.equal(state.labels.has('qa-slot:qa2'), true)
  assert.equal(state.calls.some((call) => call.href.includes('vercel.com')), false)
})

test('closing or unlabeling is not an action this script aliases', async () => {
  const { state, deps } = harness({
    pulls: [pr({ number: 11, sha: SHA_A, labels: [] })],
    deployments: [deployment()],
  })
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'unlabeled',
    PR_NUMBER: '11',
    LABEL_NAME: 'qa-slot:qa',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  await run(baseEnv({
    GITHUB_EVENT_NAME: 'pull_request',
    PR_ACTION: 'closed',
    PR_NUMBER: '11',
    HEAD_REPO: REPO,
    BASE_REPO: REPO,
  }), deps)
  assert.equal(state.aliases.length, 0)
})

test('the workflow file does not give a fork the token', () => {
  const yaml = readFileSync(new URL('../workflows/qa-alias.yml', import.meta.url), 'utf8')
  assert.equal(yaml.includes('pull_request_target'), false)
  assert.match(yaml, /contents: read/)
  assert.match(yaml, /deployments: read/)
  assert.match(yaml, /issues: write/)
  assert.match(yaml, /pull-requests: write/)
  assert.equal(yaml.includes('contents: write'), false)
  assert.match(yaml, /VERCEL_TOKEN: \$\{\{ secrets\.VERCEL_TOKEN \}\}/)
  assert.equal(yaml.includes('echo') && yaml.includes('VERCEL_TOKEN'), false)
  assert.match(yaml, /run: node \.github\/scripts\/qa-alias\.mjs/)
  assert.match(yaml, /types: \[labeled, synchronize\]/)
  assert.match(yaml, /branches: \[dev\]/)
  assert.match(yaml, /github.event_name == 'push'/)
  assert.equal(yaml.includes('unlabeled'), false)
  assert.equal(yaml.includes('closed'), false)
  assert.match(yaml, /head\.repo\.full_name == github\.repository/)
  assert.equal(publicReason(`x ${TOKEN}`, [TOKEN]).includes(TOKEN), false)
  assert.equal(redact(`bearer ${GH}`, [GH]).includes(GH), false)
})
