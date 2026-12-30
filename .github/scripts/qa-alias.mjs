// Point one stable QA hostname at a pull request's READY Vercel preview.
//
// The token is read from the environment and sent only as an Authorization
// header. This file never writes the token to a log, an error, or a comment.
// Hostnames are a fixed allowlist. A deployment is aliased only after the
// Vercel API says it belongs to this project, is READY, is not production,
// and was built from the pull request's head commit.

import { pathToFileURL } from 'node:url'

export const REPO = 'andrewwhite7/quote-master'
export const TEAM_SLUG = 'andrewjwhitework-3878s-projects'
export const PROJECT_NAME = 'quote-master'
export const PROJECT_ID = 'prj_CD5NQTlKQDQbC98SdUL6jOJKuTSJ'
export const MARKER = '<!-- qa-alias-bot -->'
export const SIGNATURE = '— qa-alias bot'

// Label -> hostname. Nothing else is ever passed to the alias API.
export const SLOTS = Object.freeze({
  'qa-slot:qa': 'qa.squatchflow.com',
  'qa-slot:qa2': 'qa2.squatchflow.com',
})

export const LABEL_META = Object.freeze({
  'qa-slot:qa': {
    color: '1B4F72',
    description: 'Stable host https://qa.squatchflow.com for QA Bot',
  },
  'qa-slot:qa2': {
    color: '0E6B4F',
    description: 'Stable host https://qa2.squatchflow.com for QA Bot 2',
  },
})

const POLL_INTERVAL_MS = 15_000
const BUILD_TIMEOUT_MS = 15 * 60_000
const READY_TIMEOUT_MS = 2 * 60_000
const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9]+$/
const SHA = /^[0-9a-f]{40}$/
const PR_NUMBER = /^[1-9][0-9]*$/

const SLOT_LINE = /<!-- slot=(qa2|qa) host=(qa2\.squatchflow\.com|qa\.squatchflow\.com) sha=([0-9a-f]{40}) deployment=(dpl_[A-Za-z0-9]+) -->/g

export function redact(value, secrets) {
  let text = String(value ?? '')
  const list = (secrets || []).filter((secret) => typeof secret === 'string' && secret.length >= 4)
  list.sort((a, b) => b.length - a.length)
  for (const secret of list) text = text.split(secret).join('[redacted]')
  return text
}

export function isSlotLabel(name) {
  return Object.prototype.hasOwnProperty.call(SLOTS, name)
}

export function slotKey(label) {
  if (label === 'qa-slot:qa') return 'qa'
  if (label === 'qa-slot:qa2') return 'qa2'
  return ''
}

export function isProjectPreviewHost(host) {
  if (typeof host !== 'string') return false
  if (!/^[a-z0-9.-]+$/.test(host)) return false
  if (host === 'quote-master.vercel.app') return true
  return host.startsWith('quote-master-')
    && host.endsWith(`-${TEAM_SLUG}.vercel.app`)
}

export function classifyDeployment(dep, { sha } = {}) {
  if (!dep || typeof dep !== 'object') return { ok: false, reason: 'Deployment response was empty.' }
  if (dep.projectId !== PROJECT_ID) return { ok: false, reason: 'Deployment is not part of the quote-master project.' }
  if (dep.name && dep.name !== PROJECT_NAME) return { ok: false, reason: 'Deployment project name is not quote-master.' }
  const meta = dep.meta && typeof dep.meta === 'object' ? dep.meta : {}
  const commit = meta.githubCommitSha || dep.gitSource?.sha || ''
  if (commit !== sha) return { ok: false, reason: 'Deployment commit does not match the pull request head.' }
  if (meta.githubOrg && meta.githubOrg !== 'andrewwhite7') return { ok: false, reason: 'Deployment is not from andrewwhite7/quote-master.' }
  if (meta.githubRepo && meta.githubRepo !== 'quote-master') return { ok: false, reason: 'Deployment is not from andrewwhite7/quote-master.' }
  const ready = dep.readyState || dep.state || ''
  if (ready !== 'READY') return { ok: false, reason: `Deployment is ${ready || 'not ready'}.`, pending: ready === 'BUILDING' || ready === 'QUEUED' || ready === 'INITIALIZING' }
  if (dep.target === 'production') return { ok: false, reason: 'Refusing to alias a production deployment.' }
  if (dep.target && dep.target !== 'preview') return { ok: false, reason: `Refusing a deployment targeted at ${dep.target}.` }
  const branch = meta.githubCommitRef || dep.gitSource?.ref || ''
  if (branch === 'dev' || branch === 'main') {
    return { ok: false, reason: 'Refusing to alias a dev or main deployment to a QA slot.' }
  }
  const id = dep.id || dep.uid || ''
  if (!DEPLOYMENT_ID.test(id)) return { ok: false, reason: 'Unexpected deployment id.' }
  const host = String(dep.url || '').replace(/^https:\/\//, '').replace(/\/.*$/, '')
  if (!isProjectPreviewHost(host)) return { ok: false, reason: 'Deployment URL is not a quote-master preview host.' }
  return { ok: true, id, host }
}

export function publicReason(text, secrets) {
  return redact(text, secrets)
    .replace(/\r/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/<!--/g, '')
    .replace(/-->/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

export function parseSlots(body) {
  const found = new Map()
  const text = String(body || '')
  for (const match of text.matchAll(SLOT_LINE)) {
    const slot = match[1]
    const host = match[2]
    const label = slot === 'qa2' ? 'qa-slot:qa2' : 'qa-slot:qa'
    if (SLOTS[label] !== host) continue
    found.set(slot, { slot, host, sha: match[3], deploymentId: match[4], ok: true })
  }
  return found
}

export function renderComment(slots, secrets) {
  const ordered = ['qa', 'qa2'].map((key) => slots.get(key)).filter(Boolean)
  const lines = [MARKER]
  for (const slot of ordered) {
    if (slot.ok) {
      lines.push(`<!-- slot=${slot.slot} host=${slot.host} sha=${slot.sha} deployment=${slot.deploymentId} -->`)
    } else {
      lines.push(`<!-- slot=${slot.slot} host=${slot.host} status=failed -->`)
    }
  }
  lines.push('', '**QA host**', '')
  if (ordered.length === 0) {
    lines.push('No QA slot on this pull request is aliased by this workflow. An alias left from an earlier claim was not removed.')
    lines.push('')
  }
  for (const slot of ordered) {
    if (slot.ok) {
      lines.push(`https://${slot.host} serves \`${slot.sha}\`.`)
    } else {
      lines.push(`https://${slot.host} was not updated. ${publicReason(slot.reason || 'The alias was left as it was.', secrets)}`)
    }
    lines.push('')
  }
  lines.push(SIGNATURE)
  return lines.join('\n')
}

function assertSha(sha) {
  if (!SHA.test(sha || '')) throw new Error('Refusing a commit SHA that is not 40 hex characters.')
}

function assertPr(number) {
  if (!PR_NUMBER.test(String(number || ''))) throw new Error('Refusing a pull request number that is not a positive integer.')
}

function sameRepo(pr) {
  const head = pr?.head?.repo?.full_name
  const base = pr?.base?.repo?.full_name
  return Boolean(head && base && head === base && head === REPO)
}

function labelsOf(pr) {
  return (pr?.labels || []).map((label) => label.name).filter((name) => isSlotLabel(name))
}

function previewHostFromUrl(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return ''
    return isProjectPreviewHost(url.hostname) ? url.hostname : ''
  } catch {
    return ''
  }
}

export async function run(env, deps = {}) {
  const secrets = [env.VERCEL_TOKEN, env.GH_TOKEN, env.GITHUB_TOKEN]
  const log = (message) => (deps.log || console.log)(redact(message, secrets))
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const now = deps.now || (() => Date.now())
  const fetchImpl = deps.fetch || globalThis.fetch
  const timeouts = {
    intervalMs: deps.intervalMs ?? POLL_INTERVAL_MS,
    buildMs: deps.buildMs ?? BUILD_TIMEOUT_MS,
    readyMs: deps.readyMs ?? READY_TIMEOUT_MS,
  }

  function scrub(error) {
    const message = publicReason(error?.message || 'QA alias failed.', secrets)
    const next = new Error(message)
    next.logged = true
    return next
  }

  async function request(url, { method = 'GET', headers, body } = {}) {
    let response
    try {
      response = await fetchImpl(url, { method, headers, body })
    } catch (error) {
      throw scrub(error)
    }
    const text = await response.text()
    let json = null
    if (text) {
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
    }
    return { status: response.status, json }
  }

  function githubHeaders(hasBody) {
    if (!env.GH_TOKEN) throw new Error('GH_TOKEN is not set.')
    return {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'qa-alias-bot',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    }
  }

  async function gh(pathname, { method = 'GET', body, ok = [200, 201, 204] } = {}) {
    const result = await request(`https://api.github.com${pathname}`, {
      method,
      headers: githubHeaders(body != null),
      body: body == null ? undefined : JSON.stringify(body),
    })
    if (!ok.includes(result.status)) {
      throw new Error(`GitHub ${method} ${pathname.split('?')[0]} failed (${result.status}).`)
    }
    return result.json
  }

  function vercelUrl(pathname, query) {
    const url = new URL(`https://api.vercel.com${pathname}`)
    url.searchParams.set('slug', TEAM_SLUG)
    for (const [key, value] of Object.entries(query || {})) {
      if (value != null && value !== '') url.searchParams.set(key, value)
    }
    return url
  }

  async function vercel(pathname, { method = 'GET', body, query } = {}) {
    if (!env.VERCEL_TOKEN) throw new Error('VERCEL_TOKEN is not set.')
    const headers = { Authorization: `Bearer ${env.VERCEL_TOKEN}` }
    if (body != null) headers['Content-Type'] = 'application/json'
    const result = await request(vercelUrl(pathname, query), {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
    })
    return result
  }

  function vercelError(result) {
    const message = result.json?.error?.message || result.json?.message
    if (typeof message === 'string' && message.trim()) return publicReason(message, secrets)
    return `Vercel returned HTTP ${result.status}.`
  }

  async function ensureLabels() {
    for (const [name, meta] of Object.entries(LABEL_META)) {
      const result = await request(`https://api.github.com/repos/${REPO}/labels`, {
        method: 'POST',
        headers: githubHeaders(true),
        body: JSON.stringify({ name, color: meta.color, description: meta.description }),
      })
      if (result.status === 201) {
        log(`Created label ${name}.`)
        continue
      }
      // 422 is "already exists". Any other status is a real failure.
      if (result.status === 422) continue
      throw new Error(`Could not create label ${name} (GitHub HTTP ${result.status}).`)
    }
  }

  async function listOpenPulls() {
    const pulls = []
    for (let page = 1; page <= 10; page += 1) {
      const batch = await gh(`/repos/${REPO}/pulls?state=open&per_page=100&page=${page}`)
      if (!Array.isArray(batch) || batch.length === 0) break
      pulls.push(...batch)
      if (batch.length < 100) break
    }
    return pulls
  }

  async function getPull(number) {
    assertPr(number)
    return gh(`/repos/${REPO}/pulls/${number}`)
  }

  async function listComments(number) {
    assertPr(number)
    const comments = []
    for (let page = 1; page <= 5; page += 1) {
      const batch = await gh(`/repos/${REPO}/issues/${number}/comments?per_page=100&page=${page}`)
      if (!Array.isArray(batch) || batch.length === 0) break
      comments.push(...batch)
      if (batch.length < 100) break
    }
    return comments
  }

  async function writeComment(number, slots) {
    const body = renderComment(slots, secrets)
    const existing = (await listComments(number)).filter((comment) => String(comment.body || '').includes(MARKER))
    if (existing.length > 0) {
      await gh(`/repos/${REPO}/issues/comments/${existing[0].id}`, {
        method: 'PATCH',
        body: { body },
      })
      return
    }
    await gh(`/repos/${REPO}/issues/${number}/comments`, { method: 'POST', body: { body } })
  }

  async function recordSlot(number, slot) {
    const comments = await listComments(number)
    const current = parseSlots(comments.find((comment) => String(comment.body || '').includes(MARKER))?.body)
    current.set(slot.slot, slot)
    await writeComment(number, current)
  }

  async function releaseSlot(number, label, claimedBy) {
    const slot = slotKey(label)
    const host = SLOTS[label]
    const comments = await listComments(number)
    const current = parseSlots(comments.find((comment) => String(comment.body || '').includes(MARKER))?.body)
    current.delete(slot)
    if (current.size === 0) {
      current.set(slot, {
        slot,
        host,
        ok: false,
        reason: `The ${slot} slot moved to #${claimedBy}. The alias was left in place.`,
      })
    }
    await writeComment(number, current)
  }

  async function claimSlot(number, label) {
    assertPr(number)
    const pulls = await listOpenPulls()
    for (const pr of pulls) {
      if (String(pr.number) === String(number)) continue
      const names = (pr.labels || []).map((item) => item.name)
      if (!names.includes(label)) continue
      await gh(`/repos/${REPO}/issues/${pr.number}/labels/${encodeURIComponent(label)}`, {
        method: 'DELETE',
        ok: [200, 204, 404],
      })
      log(`Removed ${label} from #${pr.number}.`)
      try {
        await releaseSlot(pr.number, label, number)
      } catch (error) {
        log(`Could not update the comment on #${pr.number}. ${publicReason(error.message, secrets)}`)
      }
    }
  }

  async function loadProject() {
    const result = await vercel(`/v9/projects/${PROJECT_ID}`)
    if (result.status !== 200) throw new Error(`Could not read the quote-master project (${vercelError(result)}).`)
    const project = result.json || {}
    if (project.id !== PROJECT_ID || project.name !== PROJECT_NAME) {
      throw new Error('Refusing to alias: Vercel did not return the quote-master project.')
    }
    const org = project.link?.org
    const repo = project.link?.repo
    if ((org && org !== 'andrewwhite7') || (repo && repo !== 'quote-master')) {
      throw new Error('Refusing to alias: the Vercel project is not linked to this GitHub repository.')
    }
    return project
  }

  async function deploymentFromId(id, sha) {
    if (!DEPLOYMENT_ID.test(id)) return { ok: false, reason: 'Unexpected deployment id.' }
    const result = await vercel(`/v13/deployments/${id}`)
    if (result.status !== 200) {
      return { ok: false, reason: vercelError(result), pending: result.status === 404 || result.status >= 500 }
    }
    return classifyDeployment(result.json, { sha })
  }

  async function githubPreviewHosts(sha) {
    const deployments = await gh(`/repos/${REPO}/deployments?sha=${sha}&per_page=20`)
    if (!Array.isArray(deployments)) return []
    const hosts = []
    for (const deployment of deployments) {
      if (deployment.environment && !/^preview$/i.test(deployment.environment)) continue
      if (!/^[0-9]+$/.test(String(deployment.id))) continue
      const statuses = await gh(`/repos/${REPO}/deployments/${deployment.id}/statuses?per_page=20`)
      if (!Array.isArray(statuses)) continue
      for (const status of statuses) {
        if (status.state !== 'success') continue
        const host = previewHostFromUrl(status.environment_url)
        if (host) hosts.push(host)
      }
    }
    return hosts
  }

  let projectReady = null
  async function ensureProject() {
    if (!projectReady) projectReady = loadProject()
    return projectReady
  }

  async function findDeployment(sha) {
    assertSha(sha)
    await ensureProject()
    const listed = await vercel('/v7/deployments', {
      query: { projectId: PROJECT_ID, sha, limit: '20' },
    })
    if (listed.status !== 200) throw new Error(`Could not list deployments (${vercelError(listed)}).`)
    const items = Array.isArray(listed.json?.deployments) ? listed.json.deployments : []
    let building = false
    let failed = false
    let sawPreview = false
    for (const item of items) {
      if (item.projectId && item.projectId !== PROJECT_ID) continue
      const state = item.readyState || item.state || ''
      if (item.target === 'production') continue
      sawPreview = true
      if (state === 'BUILDING' || state === 'QUEUED' || state === 'INITIALIZING') building = true
      if (state === 'ERROR' || state === 'CANCELED' || state === 'BLOCKED') failed = true
      const verdict = await deploymentFromId(item.uid || item.id || '', sha)
      if (verdict.ok) return verdict
      if (verdict.pending) building = true
    }
    if (!building) {
      for (const host of await githubPreviewHosts(sha)) {
        const result = await vercel(`/v13/deployments/${encodeURIComponent(host)}`)
        if (result.status !== 200) continue
        const verdict = classifyDeployment(result.json, { sha })
        if (verdict.ok) return verdict
        if (verdict.pending) building = true
      }
    }
    if (building || items.length === 0) return { ok: false, pending: true }
    if (failed || sawPreview) {
      return { ok: false, terminal: true, reason: `The preview deployment for ${sha} failed.` }
    }
    return { ok: false, terminal: true, reason: `No preview deployment for ${sha}. Production deployments are not aliased.` }
  }

  async function assignAlias(id, host) {
    if (!DEPLOYMENT_ID.test(id)) throw new Error('Refusing to alias an unexpected deployment id.')
    if (!Object.values(SLOTS).includes(host)) throw new Error('Refusing to alias a host that is not a QA slot.')
    const result = await vercel(`/v2/deployments/${id}/aliases`, {
      method: 'POST',
      body: { alias: host },
    })
    if (result.status === 409) {
      const message = vercelError(result)
      if (/already assigned/i.test(message)) return { ok: true }
      throw new Error(message)
    }
    if (result.status === 400) {
      const message = vercelError(result)
      if (/cert/i.test(message) && /not ready/i.test(message)) return { pendingCert: true }
      if (/not READY/i.test(message)) return { pending: true }
      throw new Error(message)
    }
    if (result.status !== 200 && result.status !== 201) throw new Error(vercelError(result))
    if (result.json?.alias !== host) throw new Error('Vercel assigned a different hostname than the QA slot.')
    return { ok: true }
  }

  async function aliasSlot(number, label, { timeoutMs, expectedSha }) {
    if (!isSlotLabel(label)) throw new Error('Unknown QA slot.')
    const host = SLOTS[label]
    const slot = slotKey(label)
    try {
      await ensureProject()
      await claimSlot(number, label)
      const started = now()
      while (true) {
        const pr = await getPull(number)
        if (!sameRepo(pr)) {
          log(`Skipping #${number}: head repository is not ${REPO}.`)
          return
        }
        if (!labelsOf(pr).includes(label)) {
          log(`#${number} no longer has ${label}. The alias was left as it was.`)
          return
        }
        const sha = pr.head?.sha || ''
        assertSha(sha)
        if (expectedSha && sha !== expectedSha) {
          log(`#${number} moved past ${expectedSha}. Leaving it for the newer run.`)
          return
        }
        const found = await findDeployment(sha)
        if (found.terminal) throw new Error(found.reason)
        if (found.ok) {
          const again = await getPull(number)
          if (!sameRepo(again)) {
            log(`Skipping #${number}: head repository is not ${REPO}.`)
            return
          }
          if (!labelsOf(again).includes(label)) {
            log(`#${number} no longer has ${label}. The alias was left as it was.`)
            return
          }
          if (again.head?.sha !== sha) {
            await sleep(timeouts.intervalMs)
            continue
          }
          const aliased = await assignAlias(found.id, host)
          if (aliased.pendingCert || aliased.pending) {
            if (now() - started >= timeoutMs) {
              throw new Error(aliased.pendingCert
                ? `The certificate for https://${host} is not ready yet.`
                : `The preview for ${sha} was not READY in time.`)
            }
            await sleep(timeouts.intervalMs)
            continue
          }
          await recordSlot(number, { slot, host, sha, deploymentId: found.id, ok: true })
          log(`https://${host} serves ${sha}.`)
          return
        }
        if (now() - started >= timeoutMs) {
          throw new Error(`No READY preview for ${sha} after ${Math.round(timeoutMs / 1000)}s.`)
        }
        await sleep(timeouts.intervalMs)
      }
    } catch (error) {
      const wrapped = scrub(error)
      log(wrapped.message)
      try {
        await recordSlot(number, { slot, host, ok: false, reason: wrapped.message })
      } catch (commentError) {
        log(`Could not update the comment on #${number}. ${publicReason(commentError.message, secrets)}`)
      }
      throw wrapped
    }
  }

  async function aliasSha(sha, timeoutMs) {
    assertSha(sha)
    const pulls = await listOpenPulls()
    const owners = pulls.filter((pr) => sameRepo(pr) && pr.head?.sha === sha && labelsOf(pr).length > 0)
    if (owners.length === 0) {
      log(`No open same-repo pull request with a QA slot is at ${sha}.`)
      // A successful Vercel status for dev (or any other SHA) must not leave
      // qa/qa2 on that build while a pull request still holds the slot.
      await restoreHeldSlots(timeoutMs)
      return
    }
    await ensureLabels()
    for (const pr of owners) {
      for (const label of labelsOf(pr)) {
        await aliasSlot(pr.number, label, { timeoutMs, expectedSha: sha })
      }
    }
  }

  async function waitForReady(sha, timeoutMs) {
    assertSha(sha)
    await ensureProject()
    const started = now()
    while (true) {
      const listed = await vercel('/v7/deployments', {
        query: { projectId: PROJECT_ID, sha, limit: '20' },
      })
      if (listed.status !== 200) throw new Error(`Could not list deployments (${vercelError(listed)}).`)
      const items = Array.isArray(listed.json?.deployments) ? listed.json.deployments : []
      if (items.some((item) => (item.readyState || item.state) === 'READY')) return
      if (now() - started >= timeoutMs) {
        log(`No READY deployment for ${sha} after ${Math.round(timeoutMs / 1000)}s. Restoring QA slots anyway.`)
        return
      }
      await sleep(timeouts.intervalMs)
    }
  }

  async function restoreHeldSlots(timeoutMs) {
    const pulls = await listOpenPulls()
    const holders = pulls.filter((pr) => sameRepo(pr) && labelsOf(pr).length > 0)
    if (holders.length === 0) {
      log('No open pull request holds a QA slot.')
      return
    }
    await ensureLabels()
    for (const pr of holders) {
      for (const label of labelsOf(pr)) {
        await aliasSlot(pr.number, label, { timeoutMs })
      }
    }
  }

  if (env.GITHUB_REPOSITORY && env.GITHUB_REPOSITORY !== REPO) {
    throw new Error('This workflow only runs in andrewwhite7/quote-master.')
  }

  const event = env.GITHUB_EVENT_NAME || ''
  if (event === 'workflow_dispatch') {
    await ensureLabels()
    log('QA slot labels are ready.')
    return
  }

  if (event === 'pull_request') {
    if (env.HEAD_REPO !== REPO || env.BASE_REPO !== REPO || env.HEAD_REPO !== env.BASE_REPO) {
      log('Skipping: head repository is not this repository. The alias was left as it was.')
      return
    }
    await ensureLabels()
    if (env.PR_ACTION === 'labeled') {
      if (!isSlotLabel(env.LABEL_NAME)) {
        log('Ignoring a label that is not a QA slot.')
        return
      }
      await aliasSlot(env.PR_NUMBER, env.LABEL_NAME, { timeoutMs: timeouts.buildMs })
      return
    }
    if (env.PR_ACTION === 'synchronize') {
      const pr = await getPull(env.PR_NUMBER)
      if (!sameRepo(pr)) {
        log('Skipping: head repository is not this repository. The alias was left as it was.')
        return
      }
      const labels = labelsOf(pr)
      if (labels.length === 0) {
        log(`#${env.PR_NUMBER} has no QA slot.`)
        return
      }
      for (const label of labels) {
        await aliasSlot(pr.number, label, { timeoutMs: timeouts.buildMs })
      }
      return
    }
    log('Ignoring this pull_request action. The alias was left as it was.')
    return
  }

  if (event === 'deployment_status') {
    if (env.DEPLOYMENT_STATE !== 'success' || !/^preview$/i.test(env.DEPLOYMENT_ENVIRONMENT || '')) {
      log('Ignoring a deployment that is not a successful Preview. The alias was left as it was.')
      return
    }
    const repoUrl = env.DEPLOYMENT_REPO_URL || ''
    if (repoUrl && repoUrl !== `https://api.github.com/repos/${REPO}`) {
      log('Ignoring a deployment for a different repository.')
      return
    }
    await aliasSha(env.DEPLOYMENT_SHA, timeouts.readyMs)
    return
  }

  if (event === 'status') {
    // Vercel posts a commit status named "Vercel". This repo does not currently
    // create GitHub Deployments, so this is the signal that a preview finished.
    if (env.STATUS_STATE !== 'success' || env.STATUS_CONTEXT !== 'Vercel') {
      log('Ignoring a commit status that is not a successful Vercel deployment.')
      return
    }
    await aliasSha(env.STATUS_SHA, timeouts.readyMs)
    return
  }

  if (event === 'push') {
    // A push to dev updates only dev.squatchflow.com. Vercel can still move
    // the qa/qa2 domains onto that deploy when those hosts are attached to
    // the project. After the deploy is READY, put every slot still held by
    // an open labeled pull request back on that pull request's preview.
    const sha = env.GITHUB_SHA || env.PUSH_SHA || ''
    assertSha(sha)
    await waitForReady(sha, timeouts.buildMs)
    await restoreHeldSlots(timeouts.readyMs)
    return
  }

  log(`Ignoring ${event || 'an unknown event'}. The alias was left as it was.`)
}

const isDirect = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isDirect) {
  run(process.env).catch((error) => {
    if (!error?.logged) {
      const message = redact(error?.message || 'QA alias failed.', [process.env.VERCEL_TOKEN, process.env.GH_TOKEN, process.env.GITHUB_TOKEN])
      console.error(message)
    }
    process.exitCode = 1
  })
}
