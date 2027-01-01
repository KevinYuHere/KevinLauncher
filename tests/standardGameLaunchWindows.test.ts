import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { launchStandardGame } from '../src/main/services/standardGameLaunch'

// Explicit desktop integration check: a temporary windowless fixture writes only
// its PID, privilege and test input. Ordinary/offline CI may have no Explorer.
it.runIf(process.platform === 'win32' && process.env.KL_TEST_DESKTOP_BROKER === '1')(
  'starts the confirmed windowless fixture with ordinary desktop privileges', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kl-desktop-broker-'))
    try {
      const source = join(root,'Game.cs')
      const game = join(root,'Fixture Game.exe')
      const receipt = join(root,'receipt.json')
      await writeFile(source, `using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
public class Game {
  public static void Main(string[] args) {
    bool admin = new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
    File.WriteAllLines(args[0], new string[]{Process.GetCurrentProcess().Id.ToString(),
      admin.ToString(), args[1], Environment.GetEnvironmentVariable("KL_FIXTURE_VALUE")});
  }
}`)
      const csc = join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
      await promisify(execFile)(csc,['/nologo','/target:winexe','/out:'+game,source], {cwd:root,windowsHide:true})
      const worker = join(root, 'KevinStandardGame.exe')
      const build = "const { buildStandardGame } = await import('./scripts/build-standard-game.mjs'); buildStandardGame(process.argv[1])"
      await promisify(execFile)(process.execPath,['--input-type=module','-e',build,worker], {cwd:resolve('.'),windowsHide:true})
      const pid = await launchStandardGame(game,[receipt,'星港 漫游'],root,{KL_FIXTURE_VALUE:'示例'},worker)
      await expect.poll(async () => (await readFile(receipt, 'utf8').catch(() => '')).trim().split(/\r?\n/))
        .toEqual([String(pid),'False','星港 漫游','示例'])
    } finally { await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}) }
  }, 40_000)
