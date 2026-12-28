const githubOptions = {
  headers: {
    accept: 'text/plain,application/vnd.github.v3.raw'
  }
}

const maxConcurrent = 5
const waiting = []
let active = 0

async function fetchGitHub (url) {
  if (active < maxConcurrent) {
    active++
  } else {
    await new Promise(resolve => waiting.push(resolve))
  }

  try {
    const response = await globalThis.fetch(url, githubOptions)
    if (!response.ok) {
      await response.body?.cancel()
      // A missing file lets the caller try the next URL.
      if (response.status === 404) return ''
      throw new Error(`Fetch call got a response with status code ${response.status}`, { cause: response })
    }
    return await response.text()
  } finally {
    // Hand the slot directly to the next waiter, including on body read errors.
    if (waiting.length) {
      waiting.shift()()
    } else {
      active--
    }
  }
}

module.exports = fetchGitHub
