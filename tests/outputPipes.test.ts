import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { guardOutputPipe } from '../src/main/services/outputPipes'

it('keeps a GUI child alive after both inherited pipes close', async () => {
  const source = fileURLToPath(new URL('../src/main/services/outputPipes.ts', import.meta.url))
  const fixture = [
    'const {guardProcessOutput}=require(process.argv[1]);guardProcessOutput()',
    "process.on('message',()=>{",
    "  let errors=0;const closed=()=>{if(++errors!==2)return;setImmediate(()=>{console.error('later IPC error');console.log('after close');process.send('survived',()=>process.disconnect())})}",
    "  for(const stream of [process.stdout,process.stderr])stream.once(require('node:events').errorMonitor,e=>{if(e.code!=='EPIPE')throw e;closed()})",
    "  process.stdout.write('progress');console.error('original IPC error')",
    "});process.send('ready')"
  ].join('\n')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', fixture, source], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  })
  const exited = once(child, 'exit')
  const message = () =>
    Promise.race([
      once(child, 'message').then(([value]) => value),
      exited.then(([code]) => {
        throw Error('child exited early: ' + code)
      })
    ])
  try {
    expect(await message()).toBe('ready')
    const closed = Promise.all([once(child.stdout!, 'close'), once(child.stderr!, 'close')])
    child.stdout!.destroy()
    child.stderr!.destroy()
    await closed
    const next = message()
    child.send('write')
    expect(await next).toBe('survived')
    expect(await exited).toEqual([0, null])
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
})
it('handles synchronous EPIPE once and preserves all other write failures', () => {
  const fault = Object.assign(Error('pipe closed'), { code: 'EPIPE' })
  const stream = new Writable({
    write() {
      throw fault
    }
  })
  guardOutputPipe(stream)
  expect(() => stream.write('first')).not.toThrow()
  expect(stream.write('second')).toBe(true)
  const other = Object.assign(Error('disk full'), { code: 'ENOSPC' })
  const output = new Writable({
    write() {
      throw other
    }
  })
  guardOutputPipe(output)
  expect(() => output.write('error')).toThrow(other)
  expect(() => output.emit('error', other)).toThrow(other)
})
