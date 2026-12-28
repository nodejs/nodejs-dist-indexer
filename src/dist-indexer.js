#!/usr/bin/env node

'use strict'

const fs = require('fs')
const path = require('path')
const argv = require('minimist')(process.argv.slice(2))
const semver = require('semver')

const transformFilename = require('./transform-filename')
const decodeRef = require('./decode-ref')
const fetchGitHub = require('./fetch-github')
const isSecurityRelease = require('./is-security-release')

const versionCachePath = path.join(process.env.HOME, '.dist-indexer-version-cache')

// needs auth: githubContentUrl = 'https://api.github.com/repos/nodejs/node/contents'
const githubContentUrl = 'https://raw.githubusercontent.com/nodejs/{repo}/{gitref}'
const npmPkgJsonUrl = `${githubContentUrl}/deps/npm/package.json`
const v8VersionUrl = [
  `${githubContentUrl}/deps/v8/src/version.cc`,
  `${githubContentUrl}/deps/v8/include/v8-version.h`
]
const uvVersionUrl = [
  `${githubContentUrl}/deps/uv/include/uv-version.h`,
  `${githubContentUrl}/deps/uv/src/version.c`,
  `${githubContentUrl}/deps/uv/include/uv.h`,
  `${githubContentUrl}/deps/uv/include/uv/version.h`
]
const sslHeaderUrls = [
  `${githubContentUrl}/deps/openssl/openssl/include/openssl/opensslv.h`,
  `${githubContentUrl}/deps/openssl/config/archs/linux-x86_64/asm/include/openssl/opensslv.h`
]
const sslMakefileUrl = `${githubContentUrl}/deps/openssl/openssl/Makefile`
const zlibVersionUrl = `${githubContentUrl}/deps/zlib/zlib.h`
const modVersionUrl = [
  `${githubContentUrl}/src/node_version.h`,
  `${githubContentUrl}/src/node.h`
]
const ltsVersionUrl = `${githubContentUrl}/src/node_version.h`
const isSecurityUrl = 'https://github.com/nodejs/{repo}/commits/{gitref}.atom'

if (typeof argv.dist !== 'string') {
  throw new Error('Missing --dist <directory> argument')
}

if (typeof argv.indexjson !== 'string') {
  throw new Error('Missing --indexjson <directory> argument')
}

if (typeof argv.indextab !== 'string') {
  throw new Error('Missing --indextab <directory> argument')
}

if (!fs.statSync(argv.dist).isDirectory()) { throw new Error('"%s" is not a directory') }

let versionCache = {}

try {
  versionCache = JSON.parse(fs.readFileSync(versionCachePath, 'utf8'))
} catch (e) {}

function saveVersionCache () {
  fs.writeFileSync(versionCachePath, JSON.stringify(versionCache), 'utf8')
}

function cacheGet (gitref, prop) {
  return versionCache[gitref] && versionCache[gitref][prop]
}

function cachePut (gitref, prop, value) {
  if (prop && (value || value === false)) {
    (versionCache[gitref] || (versionCache[gitref] = {}))[prop] = value
  }
}

function fetch (url, gitref) {
  const refparts = gitref.split('/')
  const repo = refparts[0] === 'v8-canary'
    ? 'node-v8'
    : (/^v0\.\d\./).test(refparts[1])
        ? 'node-v0.x-archive'
        : 'node'

  url = url.replace('{gitref}', refparts[1])
    .replace('{repo}', repo) +
           `?rev=${refparts[1]}`

  return fetchGitHub(url)
}

async function fetchNpmVersion (gitref) {
  if ((/\/v0\.([012345]\.\d+|6\.[0-2])$/).test(gitref)) return
  const rawData = await fetch(npmPkgJsonUrl, gitref)
  return JSON.parse(rawData).version
}

function parseVersion (rawData, pattern) {
  const parts = []
  for (const match of rawData.matchAll(pattern)) {
    parts.push(match[1])
  }
  return parts.join('.')
}

async function fetchV8Version (gitref) {
  const source = await fetch(v8VersionUrl[0], gitref)
  const version = parseVersion(source, /^#define (?:MAJOR_VERSION|MINOR_VERSION|BUILD_NUMBER|PATCH_LEVEL)\s+(\d+)$/gm)
  if (version) return version

  const header = await fetch(v8VersionUrl[1], gitref)
  return parseVersion(header, /^#define V8_(?:MAJOR_VERSION|MINOR_VERSION|BUILD_NUMBER|PATCH_LEVEL)\s+(\d+)$/gm)
}

async function fetchUvVersion (gitref) {
  if ((/\/v0\.([01234]\.\d+|5\.0)$/).test(gitref)) return
  for (const url of uvVersionUrl) {
    const rawData = await fetch(url, gitref)
    const version = parseVersion(rawData, /^#define UV_VERSION_(?:MAJOR|MINOR|PATCH)\s+(\d+)$/gm)
    if (version) return version
  }
  return ''
}

async function fetchSslVersion (gitref) {
  if ((/\/v0\.([01234]\.\d+|5\.[0-4])$/).test(gitref)) return
  for (const url of sslHeaderUrls) {
    const header = await fetch(url, gitref)
    const match = header.match(/^#\s*define OPENSSL_VERSION_TEXT\s+"OpenSSL ([^\s]+)/m)
    if (match) return match[1].replace(/-fips$/, '')
  }

  const makefile = await fetch(sslMakefileUrl, gitref)
  const match = makefile.match(/^VERSION=(.+)$/m)
  return match && match[1]
}

async function fetchZlibVersion (gitref) {
  if ((/\/v0\.([01234]\.\d+|5\.[0-7])$/).test(gitref)) return
  const header = await fetch(zlibVersionUrl, gitref)
  const match = header.match(/^#define ZLIB_VERSION\s+"(.+)"$/m)
  return match && match[1]
}

async function fetchModVersion (gitref) {
  if ((/\/v0\.1\.\d+$/).test(gitref)) return
  const versionHeader = await fetch(modVersionUrl[0], gitref)
  let match = versionHeader.match(/^#define NODE_MODULE_VERSION\s+((?!NODE_EMBEDDER_MODULE_VERSION)[^\s]+)\s+.+$/m)
  if (match) return match[1]

  const nodeHeader = await fetch(modVersionUrl[1], gitref)
  match = nodeHeader.match(/^#define NODE_MODULE_VERSION\s+\(?([^\s)]+)\)?\s+.+$/m)
  return match && match[1]
}

async function fetchLtsVersion (gitref) {
  const header = await fetch(ltsVersionUrl, gitref)
  if (!/^#define NODE_VERSION_IS_LTS 1$/m.test(header)) return false
  const match = header.match(/^#define NODE_VERSION_LTS_CODENAME "([^"]+)"$/m)
  return match && match[1]
}

async function fetchSecurity (gitref) {
  return isSecurityRelease(await fetch(isSecurityUrl, gitref))
}

const ignoreDirectoryDate = new Date('2019-10-01')

async function dirDate (dir) {
  const directory = path.join(argv.dist, dir)
  const files = await fs.promises.readdir(directory)
  let earliest
  await Promise.all(files.map(async file => {
    const stat = await fs.promises.stat(path.join(directory, file))
    // Preserve historical release dates that included directory timestamps.
    if (!stat.isFile() && stat.mtime >= ignoreDirectoryDate) return
    if (!earliest || stat.mtime < earliest) earliest = stat.mtime
  }))
  return earliest
}

async function dirFiles (dir) {
  const contents = await fs.promises.readFile(path.join(argv.dist, dir, 'SHASUMS256.txt'), 'utf8')
  return contents.split('\n').map((line) => {
    const seg = line.split(/\s+/)
    return seg.length >= 2 && seg[1]
  })
    .map(transformFilename)
    .filter(Boolean)
    .sort()
}

async function fetchMetadata (gitref, key, fetcher, label) {
  const cached = cacheGet(gitref, key)
  if (cached !== undefined) return cached

  try {
    const value = await fetcher(gitref)
    cachePut(gitref, key, value)
    return value
  } catch (err) {
    console.error(err)
    console.error('(ignoring error fetching %s for %s)', label, gitref)
  }
}

async function inspectDir (dir) {
  const gitref = decodeRef(dir)
  if (!gitref) {
    const stat = await fs.promises.stat(path.join(argv.dist, dir))
    if (stat.isDirectory() && !(/^(latest|npm$|patch$|v0\.10\.16-isaacs-manual$)/).test(dir)) {
      console.error(`Ignoring directory "${dir}" (can't decode ref)`)
    }
    return
  }

  let files
  try {
    files = await dirFiles(dir)
  } catch {
    console.error(`Ignoring directory "${dir}" (can't decode dir contents)`)
    return
  }

  let date
  try {
    date = await dirDate(dir)
  } catch (err) {
    console.error(err)
    console.error('(ignoring directory due to error %s)', dir)
    return
  }

  const [npm, v8, uv, zlib, openssl, modules, lts, security] = await Promise.all([
    fetchMetadata(gitref, 'npm', fetchNpmVersion, 'npm version'),
    fetchMetadata(gitref, 'v8', fetchV8Version, 'V8 version'),
    fetchMetadata(gitref, 'uv', fetchUvVersion, 'uv version'),
    fetchMetadata(gitref, 'zlib', fetchZlibVersion, 'zlib version'),
    fetchMetadata(gitref, 'ssl', fetchSslVersion, 'OpenSSL version'),
    fetchMetadata(gitref, 'mod', fetchModVersion, 'modules version'),
    fetchMetadata(gitref, 'lts', fetchLtsVersion, 'LTS version'),
    fetchMetadata(gitref, 'security', fetchSecurity, 'security release')
  ])

  return {
    version: dir,
    date: date.toISOString().substring(0, 10),
    files,
    npm,
    v8,
    uv,
    zlib,
    openssl,
    modules,
    lts,
    security
  }
}

async function main () {
  const entries = await fs.promises.readdir(argv.dist)
  const results = await Promise.all(entries.sort().reverse().map(inspectDir))
  const dirs = results.filter(Boolean)
  dirs.sort((d1, d2) => semver.compare(d2.version, d1.version))

  saveVersionCache()

  const jsonOut = fs.createWriteStream(argv.indexjson, 'utf8')
  const tabOut = fs.createWriteStream(argv.indextab, 'utf8')

  function tabWrite () {
    const args = [].slice.call(arguments).map((a) => a || '-')
    tabOut.write(args.join('\t') + '\n')
  }

  jsonOut.write('[\n')
  tabWrite('version', 'date', 'files', 'npm', 'v8', 'uv', 'zlib', 'openssl', 'modules', 'lts', 'security')

  dirs.forEach((dir, i) => {
    jsonOut.write(JSON.stringify(dir) + (i !== dirs.length - 1 ? ',\n' : '\n'))
    tabWrite(
      dir.version,
      dir.date,
      dir.files.join(','),
      dir.npm,
      dir.v8,
      dir.uv,
      dir.zlib,
      dir.openssl,
      dir.modules,
      dir.lts,
      dir.security
    )
  })

  jsonOut.write(']\n')

  jsonOut.end()
  tabOut.end()
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
