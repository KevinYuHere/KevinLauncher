import { guardProcessOutput } from './outputPipes'
import { recordDiagnostic } from './logger'

// Install before any IPC registration, in launcher, installer and uninstaller modes.
guardProcessOutput()
const original = console.error
console.error = function (...args: unknown[]) {
  // Electron reports missing handlers itself; there is no application handler to catch that error.
  if (
    typeof args[0] === 'string' &&
    /^Error occurred in handler for /.test(args[0]) &&
    args
      .slice(1)
      .some((error) => error instanceof Error && error.message.startsWith('No handler registered for '))
  ) {
    recordDiagnostic('IPC:', ...args)
  }
  return original.apply(this, args)
}
