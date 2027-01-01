import { promises as fs } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { lstatOrNull } from '../src/main/services/directoryPath'
import { numberHeader } from '../src/main/services/httpHeaders'

afterEach(() => { vi.restoreAllMocks() })

it('accepts only nonnegative safe integer byte counts in decimal', () => {
  expect(numberHeader('0000')).toBe(0)
  expect(numberHeader('123')).toBe(123)
  for (const value of [undefined, null, '', ' 1', '-2', '1.1', '1e2', '0xff', '9007199254740992']) {
    expect(numberHeader(value)).toBeNull()
  }
})

it('only treats a missing path as absent', async () => {
  const stat = vi.spyOn(fs, 'lstat')
  stat.mockRejectedValueOnce({ code: 'ENOENT' })
  expect(await lstatOrNull('missing')).toBeNull()
  for (const code of ['EACCES', 'EPERM', 'ENOTDIR']) {
    stat.mockRejectedValueOnce({ code })
    await expect(lstatOrNull('error')).rejects.toMatchObject({ code })
  }
})
