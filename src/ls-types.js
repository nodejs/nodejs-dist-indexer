#!/usr/bin/env node

const fs = require('node:fs/promises')
const transformFilename = require('./transform-filename')

async function lsTypes (dir, dones) {
  const files = await fs.readdir(dir)
  const types = []
  for (const file of files) {
    if (dones && !file.endsWith('.done')) continue
    const type = transformFilename(dones ? file.slice(0, -5) : file)
    if (type) types.push(type)
  }
  return types.sort()
}

async function main () {
  const dones = process.argv[2] === '-d'
  const dirs = process.argv.slice(dones ? 3 : 2)

  for (const dir of dirs) {
    let stat
    try {
      stat = await fs.stat(dir)
    } catch {
      continue
    }
    if (!stat.isDirectory()) continue

    const files = await lsTypes(dir, dones)
    if (files.length) console.log('%s: %s', dir, files.join(' '))
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error(err)
    process.exitCode = 1
  })
}
