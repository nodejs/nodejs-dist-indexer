const assert = require('node:assert/strict')
const { it } = require('node:test')
const { setImmediate } = require('node:timers/promises')
const fetchGitHub = require('../src/fetch-github')

it('limits concurrent GitHub requests until their bodies finish', async t => {
  let active = 0
  let peak = 0
  t.mock.method(globalThis, 'fetch', async url => {
    active++
    peak = Math.max(peak, active)
    return {
      ok: true,
      async text () {
        await setImmediate()
        active--
        return url
      }
    }
  })

  const urls = Array.from({ length: 20 }, (_, i) => `https://example.org/${i}`)
  assert.deepEqual(await Promise.all(urls.map(fetchGitHub)), urls)
  assert.equal(peak, 5)
})

it('keeps queued requests moving after failures and missing files', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'missing') return new Response('missing', { status: 404 })
    if (url === 'limited') return new Response('limited', { status: 429 })
    if (url === 'offline') throw new Error('offline')
    if (url === 'broken') return { ok: true, text: async () => { throw new Error('broken body') } }
    return new Response('ok')
  })

  await Promise.all([
    assert.rejects(fetchGitHub('offline'), /offline/),
    assert.rejects(fetchGitHub('limited'), /status code 429/),
    assert.rejects(fetchGitHub('broken'), /broken body/),
    assert.rejects(fetchGitHub('offline'), /offline/),
    assert.rejects(fetchGitHub('limited'), /status code 429/),
    fetchGitHub('missing').then(body => assert.equal(body, '')),
    fetchGitHub('next').then(body => assert.equal(body, 'ok'))
  ])
})
