import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import windowsExecutable from './windows-executable.js'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'scripts', 'game-launch', 'StandardGame.cs')
const manifest = join(dirname(source), 'asInvoker.manifest')
export function buildStandardGame(file = join(root, 'out', 'native', 'KevinStandardGame.exe')) {
  const previous = statSync(file, {throwIfNoEntry: false})?.mtimeMs ?? 0
  if ([source, manifest, import.meta.filename].every(path => statSync(path).mtimeMs <= previous)) {
    windowsExecutable.assertExecutionLevel(file, 'asInvoker')
    return
  }
  mkdirSync(dirname(file), {recursive: true})
  const staged = file + '.' + randomUUID() + '.exe'
  try {
    const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    execFileSync(compiler, ['/nologo', '/optimize+', '/target:winexe', '/platform:x64', '/reference:System.Security.dll',
      '/reference:System.Web.Extensions.dll', '/win32manifest:' + manifest, '/out:' + staged, source], {windowsHide:true, stdio:'inherit'})
    windowsExecutable.assertExecutionLevel(staged, 'asInvoker')
    renameSync(staged, file)
  } finally { rmSync(staged, {force:true}) }
}

if (import.meta.main && process.platform === 'win32') buildStandardGame()
