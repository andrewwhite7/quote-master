// Vite finalizes JS chunk hashes before `vite:build-import-analysis` writes
// `__vite__mapDeps` in generateBundle. With Nuxt's chunk import map, the hash
// records CSS membership (`css:<key>:<count>`), not the CSS filename. A CSS
// edit therefore renames `entry.<hash>.css` while the JS chunk that preloads
// it keeps the same URL and new bytes. `/_nuxt/*` is cached as immutable, and
// the service worker is cache-first, so the browser keeps running the old
// bytes. Those bytes still preload the previous `entry.<hash>.css`, which
// 404s as text/plain.
//
// This pass runs after `nuxt build` and names each JS chunk from its own
// bytes (ignoring other chunk filenames) plus the final names of the chunks
// it imports. A preload-list edit changes the URL. Unchanged chunks keep theirs.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const TEXT_EXT = /\.(js|mjs|html|json|css|webmanifest|svg)$/i
const FROZEN = new Set(['sw.js', 'sw-strategy.js'])

function sha(text) {
  return createHash('sha256').update(text).digest('base64url')
}

function chunkRefRe() {
  // Next character must end the URL. A trailing `.map` / `.css` stays put.
  return /(?:\/_nuxt\/|\.\/)([A-Za-z0-9_~-]+(?:\.[A-Za-z0-9_~-]+)*\.js)(?![A-Za-z0-9_~.-])/g
}

export function isChunkPath(rel) {
  return rel.startsWith('_nuxt/') && rel.endsWith('.js') && !rel.startsWith('_nuxt/builds/')
}

function namePrefix(basename) {
  const hash = basename.match(/^(.+)\.([A-Za-z0-9_-]{6,})\.js$/)
  return hash ? `${hash[1]}.` : ''
}

function dirOf(rel) {
  const i = rel.lastIndexOf('/')
  return i === -1 ? '' : rel.slice(0, i)
}

function basename(rel) {
  const i = rel.lastIndexOf('/')
  return i === -1 ? rel : rel.slice(i + 1)
}

/** Chunk filenames this file points at, when they are real build outputs. */
export function referencedChunkPaths(content, byBase) {
  const deps = new Set()
  for (const match of content.matchAll(chunkRefRe())) {
    const path = byBase.get(match[1])
    if (path) deps.add(path)
  }
  return deps
}

function blankChunkNames(content, basenames) {
  return content.replace(chunkRefRe(), (full, name) => {
    if (!basenames.has(name)) return full
    return full.slice(0, full.length - name.length) + '\0'
  })
}

function rewriteChunkNames(content, renameBase) {
  return content.replace(chunkRefRe(), (full, name) => {
    const next = renameBase.get(name)
    if (!next || next === name) return full
    return full.slice(0, full.length - name.length) + next
  })
}

function hasDanglingName(content, base) {
  for (const needle of [`/_nuxt/${base}`, `./${base}`]) {
    let i = 0
    while ((i = content.indexOf(needle, i)) !== -1) {
      const after = content.charAt(i + needle.length)
      if (!after || !/[A-Za-z0-9_~.-]/.test(after)) return true
      i += needle.length
    }
  }
  return false
}

/**
 * Strongly connected components, dependencies first.
 * `edges` maps a file to the chunk paths it imports.
 */
function componentsLeavesFirst(nodes, edges) {
  let index = 0
  const stack = []
  const onStack = new Set()
  const idx = new Map()
  const low = new Map()
  const sccs = []

  function visit(v) {
    idx.set(v, index)
    low.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)
    for (const w of edges.get(v) || []) {
      if (!idx.has(w)) {
        visit(w)
        low.set(v, Math.min(low.get(v), low.get(w)))
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), idx.get(w)))
      }
    }
    if (low.get(v) === idx.get(v)) {
      const scc = []
      let w
      do {
        w = stack.pop()
        onStack.delete(w)
        scc.push(w)
      } while (w !== v)
      sccs.push(scc.sort())
    }
  }

  for (const node of [...nodes].sort()) {
    if (!idx.has(node)) visit(node)
  }
  return sccs
}

/**
 * @param {Record<string, string>} files relative posix paths → text
 * @returns {Record<string, string>}
 */
export function rebashChunks(files) {
  const chunks = Object.keys(files).filter(isChunkPath).sort()
  const byBase = new Map()
  for (const path of chunks) {
    const base = basename(path)
    if (byBase.has(base)) {
      throw new Error(`rebash: two chunks share the name ${base}`)
    }
    byBase.set(base, path)
  }
  const basenames = new Set(byBase.keys())

  const edges = new Map()
  const leafHash = new Map()
  const contentHash = new Map()
  for (const path of chunks) {
    const content = files[path]
    const deps = [...referencedChunkPaths(content, byBase)].filter((dep) => dep !== path).sort()
    edges.set(path, deps)
    leafHash.set(path, sha(blankChunkNames(content, basenames)))
    contentHash.set(path, sha(content))
  }

  const finalPath = new Map()
  const taken = new Map()
  for (const scc of componentsLeavesFirst(chunks, edges)) {
    const memberSet = new Set(scc)
    const external = []
    for (const path of scc) {
      for (const dep of edges.get(path) || []) {
        if (!memberSet.has(dep)) external.push(finalPath.get(dep))
      }
    }
    if (external.some((name) => !name)) {
      throw new Error('rebash: chunk hashed before a chunk it imports')
    }
    const sccSig = sha(
      scc.map((path) => leafHash.get(path)).sort().join(',') + '|' + external.sort().join(','),
    )
    for (const path of scc) {
      const digest = sha(`${leafHash.get(path)}|${contentHash.get(path)}|${sccSig}`)
      const prefix = namePrefix(basename(path))
      const dir = dirOf(path)
      let rel = `${dir}/${prefix}${digest.slice(0, 8)}.js`
      if (taken.has(rel) && taken.get(rel) !== path) {
        rel = `${dir}/${prefix}${sha(`${digest}|${path}`).slice(0, 16)}.js`
      }
      if (taken.has(rel) && taken.get(rel) !== path) {
        throw new Error(`rebash: chunk name collision on ${rel}`)
      }
      taken.set(rel, path)
      finalPath.set(path, rel)
    }
  }

  const renameBase = new Map()
  for (const [path, next] of finalPath) {
    renameBase.set(basename(path), basename(next))
  }

  const out = {}
  for (const [path, content] of Object.entries(files)) {
    const rewritten = FROZEN.has(path) ? content : rewriteChunkNames(content, renameBase)
    if (isChunkPath(path)) out[finalPath.get(path)] = rewritten
    else out[path] = rewritten
  }

  const outputBases = new Set(Object.keys(out).filter(isChunkPath).map((path) => basename(path)))
  for (const [path, content] of Object.entries(out)) {
    if (FROZEN.has(path)) continue
    for (const base of basenames) {
      if (outputBases.has(base)) continue
      if (hasDanglingName(content, base)) {
        throw new Error(`rebash: ${path} still references ${base}`)
      }
    }
  }

  return { files: out, renames: renameBase }
}

/** Replace chunk basenames without touching `_name.js` module ids. */
export function applyChunkRenames(content, renames) {
  const pairs = [...renames.entries()].filter(([from, to]) => from !== to)
  pairs.sort((a, b) => b[0].length - a[0].length)
  let out = content
  for (const [from, to] of pairs) {
    const re = new RegExp(`(?<![A-Za-z0-9_~.-])${escapeRegExp(from)}(?![A-Za-z0-9_~.-])`, 'g')
    out = out.replace(re, to)
  }
  return out
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Same algorithm as the `etag` package Nitro uses for public assets.
export function entityTag(buf) {
  const hash = createHash('sha1').update(buf).digest('base64').slice(0, 27)
  return `"${buf.length.toString(16)}-${hash}"`
}

export function refreshAssetMeta(source, readAsset) {
  return source.replace(
    /"etag": ("(?:\\.|[^"\\])*"),(\s*)"mtime": ("(?:\\.|[^"\\])*"),(\s*)"size": (\d+),(\s*)"path": "([^"]+)"/g,
    (match, _etag, gap1, mtime, gap2, _size, gap3, assetPath) => {
      const base = assetPath.split('/').pop()
      if (!base?.endsWith('.js')) return match
      const buf = readAsset(base)
      if (!buf) return match
      return `"etag": ${JSON.stringify(entityTag(buf))},${gap1}"mtime": ${mtime},${gap2}"size": ${buf.length},${gap3}"path": "${assetPath}"`
    },
  )
}

function findStaticRoot() {
  const candidates = [
    process.env.NITRO_OUTPUT_PUBLIC_DIR,
    process.env.VERCEL ? '.vercel/output/static' : undefined,
    '.output/public',
    '.vercel/output/static',
  ].filter(Boolean)
  return candidates.find((dir) => existsSync(dir) && statSync(dir).isDirectory())
}

function readTextFiles(root) {
  const files = {}
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
        continue
      }
      const rel = relative(root, abs).split(sep).join('/')
      if (rel === 'precache-manifest.json' || rel === 'version.json') continue
      if (!TEXT_EXT.test(rel)) continue
      files[rel] = readFileSync(abs, 'utf8')
    }
  }
  walk(root)
  return files
}

function writeOutput(root, before, after) {
  for (const rel of Object.keys(before)) {
    if (isChunkPath(rel) && !(rel in after)) unlinkSync(join(root, rel))
  }
  for (const [rel, content] of Object.entries(after)) {
    if (before[rel] === content) continue
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
  const beforePaths = new Set(Object.keys(before).filter(isChunkPath))
  return Object.keys(after).filter((rel) => isChunkPath(rel) && !beforePaths.has(rel)).length
}

function serverRoots(staticRoot) {
  const normalized = staticRoot.split(sep).join('/')
  const candidates = []
  if (normalized.endsWith('/public')) candidates.push(join(staticRoot, '..', 'server'))
  if (normalized.endsWith('/static')) candidates.push(join(staticRoot, '..', 'functions'))
  return candidates.filter((dir) => existsSync(dir) && statSync(dir).isDirectory())
}

function patchServerBundles(staticRoot, renames) {
  let files = 0
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
        continue
      }
      if (!/\.(mjs|js|html|json|cjs)$/i.test(entry.name)) continue
      const before = readFileSync(abs, 'utf8')
      let after = applyChunkRenames(before, renames)
      after = refreshAssetMeta(after, (base) => {
        const asset = join(staticRoot, '_nuxt', base)
        return existsSync(asset) ? readFileSync(asset) : null
      })
      if (after === before) continue
      writeFileSync(abs, after)
      files += 1
    }
  }
  for (const root of serverRoots(staticRoot)) walk(root)
  return files
}

function main() {
  const root = findStaticRoot()
  if (!root) {
    console.error('rebash: no static output directory')
    process.exit(1)
  }
  const before = readTextFiles(root)
  const chunks = Object.keys(before).filter(isChunkPath)
  if (!chunks.length) {
    console.error(`rebash: no _nuxt js chunks in ${root}`)
    process.exit(1)
  }
  const { files: after, renames } = rebashChunks(before)
  const moved = writeOutput(root, before, after)
  const patched = patchServerBundles(root, renames)
  console.log(`rebash: ${chunks.length} js chunks, ${moved} urls changed in ${root}; ${patched} server files patched`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
