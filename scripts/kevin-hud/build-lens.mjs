import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Ship the optical compositor in the versioned app alongside its renderer and recipes.
if (process.platform === 'win32') {
  const sources = ['HudLensEntry.cs', 'HudLens.cs'].map(name => join(import.meta.dirname, name))
  const directory = resolve(import.meta.dirname, '../../out/native')
  const name = 'KevinHudLens.exe', output = join(directory, name)
  const previous = statSync(output, {throwIfNoEntry: false})
  if (!previous?.isFile() || previous.size === 0 ||
      [...sources, import.meta.filename].some(file => statSync(file).mtimeMs > previous.mtimeMs)) {
    mkdirSync(directory, {recursive: true})
    const work = mkdtempSync(join(directory, '.hud-lens-'))
    const staged = join(work, name)
    try {
      const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
      execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/out:' + staged, ...sources],
        {stdio: 'inherit', windowsHide: true})
      renameSync(staged, output)
    } finally { rmSync(work, {recursive: true, force: true}) }
  }
}
