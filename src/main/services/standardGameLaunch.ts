import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { join, win32 } from 'node:path'
import { psDataLiteral, runPowerShell } from './powershell'
import { windowsCommandLine } from './windowsArguments'

function standardGameWorker(): string {
  const directory = app.isPackaged ? join(__dirname, '../native') : join(app.getAppPath(), 'out/native')
  return join(directory, 'KevinStandardGame.exe')
}

/** Only the fixed versioned worker is handed to Explorer. It rejects elevated
 * tokens and starts the approved EXE with UseShellExecute=false, then returns
 * a request-specific receipt. The pipe carries a user-encrypted envelope. */
export async function launchStandardGame(executable: string, args: string[], cwd: string, env: Record<string,string>,
  worker = standardGameWorker()): Promise<number> {
  if (!win32.isAbsolute(executable) || win32.extname(executable).toLowerCase() !== '.exe') throw Error('游戏启动程序无效')
  const channel = randomUUID()
  const receipt = randomUUID()
  const request = JSON.stringify({executable, arguments: windowsCommandLine(args), cwd, env, receipt})
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    $requestBytes = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd())
    $sealed = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(
      $requestBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))
    $security = [IO.Pipes.PipeSecurity]::new()
    $network = [Security.Principal.SecurityIdentifier]::new('S-1-5-2')
    $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network, 'FullControl', 'Deny'))
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($user, 'FullControl', 'Allow'))
    $pipe = [IO.Pipes.NamedPipeServerStream]::new('KevinLauncher.Game.${channel}', [IO.Pipes.PipeDirection]::InOut, 1,
      [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous, 4096, 4096, $security)
    try {
      $waiting = $pipe.BeginWaitForConnection($null, $null)
      $desktop = (New-Object -ComObject Shell.Application).Windows().Item([uint32]8).Document.Application
      if (-not $desktop) { 'no-desktop'; return }
      $worker = ${psDataLiteral(worker)}
      $desktop.ShellExecute($worker, '${channel}', [IO.Path]::GetDirectoryName($worker), 'open', 0)
      if (-not $waiting.AsyncWaitHandle.WaitOne(10000)) { 'not-connected'; return }
      $pipe.EndWaitForConnection($waiting)
      [void][Reflection.Assembly]::LoadFrom($worker)
      if (-not [StandardGame]::IsWorkerClient($pipe, $worker)) { 'client-mismatch'; return }
      $writer = [IO.StreamWriter]::new($pipe)
      $writer.AutoFlush = $true
      $writer.WriteLine($sealed)
      $reader = [IO.StreamReader]::new($pipe)
      $reply = $reader.ReadLineAsync()
      if (-not $reply.Wait(10000)) { 'no-reply'; return }
      $reply.Result
    } finally { $pipe.Dispose() }
  `
  const result = await runPowerShell(script, {systemOnly:true, timeout:25_000, input:request}).catch(() => '')
  const [proof, value] = result.trim().split('/')
  const pid = proof === receipt ? Number(value) : 0
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) {
    const reasons: Record<string,string> = {'no-desktop':'未找到 Windows 桌面', 'not-connected':'桌面启动服务未连接',
      'no-reply':'桌面启动服务未应答', 'client-mismatch':'桌面启动程序身份不符', failed:'游戏未通过普通权限启动检查'}
    throw Error('无法以普通用户权限启动这款游戏：' + (reasons[result.trim()] ?? '未能确认游戏进程'))
  }
  return pid
}
