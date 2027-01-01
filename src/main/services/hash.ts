import { createHash } from 'crypto'
import { createReadStream } from 'fs'

/** Hex digest of a file, streamed (never loads the whole file into memory). */
export function hashFile(path: string, algorithm: 'md5' | 'sha256', signal?: AbortSignal, sizeHint = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash(algorithm)
    // The hint only tunes buffering. Always hash through EOF, even if the file changed.
    const stream = createReadStream(path, { signal, highWaterMark: sizeHint >= 1024 * 1024 ? 512 * 1024 : undefined })
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

export const md5File = (path: string, signal?: AbortSignal, sizeHint?: number): Promise<string> => hashFile(path, 'md5', signal, sizeHint)
export const sha256File = (path: string): Promise<string> => hashFile(path, 'sha256')

export const md5Bytes = (bytes: Uint8Array): string => createHash('md5').update(bytes).digest('hex')
export const sha256Bytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
