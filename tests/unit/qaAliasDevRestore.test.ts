import { describe, expect, it } from 'vitest'
import { classifyDeployment, run } from '../../.github/scripts/qa-alias.mjs'

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_DEV = 'dddddddddddddddddddddddddddddddddddddddd'
const PROJECT_ID = 'prj_CD5NQTlKQDQbC98SdUL6jOJKuTSJ'
const TEAM_SLUG = 'andrewjwhitework-3878s-projects'
const REPO = 'andrewwhite7/quote-master'

function deployment(sha: string, ref: string, id = 'dpl_Ready123') {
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
      githubCommitRef: ref,
      githubOrg: 'andrewwhite7',
      githubRepo: 'quote-master',
    },
  }
}

describe('QA alias refuses branch deploys and restores held slots', () => {
  it('does not alias a dev or main deployment', () => {
    expect(classifyDeployment(deployment(SHA_DEV, 'dev'), { sha: SHA_DEV }).ok).toBe(false)
    expect(classifyDeployment(deployment(SHA_A, 'main'), { sha: SHA_A }).ok).toBe(false)
    expect(classifyDeployment(deployment(SHA_A, 'cursor/example'), { sha: SHA_A }).ok).toBe(true)
  })

  it('re-points a held QA slot after a dev deploy SHA', async () => {
    const preview = deployment(SHA_A, 'cursor/qa-followups', 'dpl_Preview1')
    const devDeploy = deployment(SHA_DEV, 'dev', 'dpl_DevBuild')
    const aliases: Array<{ id: string, alias: string }> = []
    const pulls = [{
      number: 11,
      state: 'open',
      labels: [{ name: 'qa-slot:qa' }],
      head: { sha: SHA_A, repo: { full_name: REPO } },
      base: { repo: { full_name: REPO } },
    }]
    const fetch = async (url: string, init: { method?: string, body?: string } = {}) => {
      const target = new URL(url)
      const method = init.method || 'GET'
      const json = (status: number, body: unknown) => ({ status, async text() { return JSON.stringify(body) } })
      if (target.hostname === 'api.github.com') {
        if (target.pathname === `/repos/${REPO}/pulls`) return json(200, pulls)
        if (target.pathname === `/repos/${REPO}/pulls/11`) return json(200, pulls[0])
        if (target.pathname === `/repos/${REPO}/labels` && method === 'POST') return json(422, { message: 'already_exists' })
        if (target.pathname.endsWith('/comments') && method === 'GET') return json(200, [])
        if (target.pathname.endsWith('/comments') && method === 'POST') return json(201, { id: 1 })
        if (target.pathname.includes('/deployments')) return json(200, [])
      }
      if (target.hostname === 'api.vercel.com') {
        if (target.pathname === `/v9/projects/${PROJECT_ID}`) {
          return json(200, { id: PROJECT_ID, name: 'quote-master', link: { org: 'andrewwhite7', repo: 'quote-master' } })
        }
        if (target.pathname === '/v7/deployments') {
          const sha = target.searchParams.get('sha')
          const items = [preview, devDeploy].filter((item) => item.meta.githubCommitSha === sha)
          return json(200, { deployments: items })
        }
        if (target.pathname.startsWith('/v13/deployments/')) {
          const id = target.pathname.split('/').pop()
          const found = [preview, devDeploy].find((item) => item.id === id)
          return found ? json(200, found) : json(404, { error: { message: 'not found' } })
        }
        if (target.pathname.includes('/aliases') && method === 'POST') {
          const body = JSON.parse(init.body || '{}') as { alias: string }
          aliases.push({ id: target.pathname.split('/')[3]!, alias: body.alias })
          return json(200, { alias: body.alias })
        }
      }
      throw new Error(`unexpected ${method} ${url}`)
    }

    await run({
      GITHUB_REPOSITORY: REPO,
      GITHUB_EVENT_NAME: 'status',
      STATUS_STATE: 'success',
      STATUS_CONTEXT: 'Vercel',
      STATUS_SHA: SHA_DEV,
      VERCEL_TOKEN: 'vercel-token-super-secret-value',
      GH_TOKEN: 'gh-token-super-secret-value',
    }, { fetch, sleep: async () => {}, intervalMs: 1, readyMs: 5, buildMs: 5, log: () => {} })

    expect(aliases).toEqual([{ id: preview.id, alias: 'qa.squatchflow.com' }])
  })
})
