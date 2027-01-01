import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256File } from '../../src/main/services/hash.ts'

if (process.platform === 'win32') {
  const destination = join(import.meta.dirname, '../../out/native')
  const name = 'KevinPatch.exe'
  const expected = '152621c33d8ba13a1182cbfe5b9c9dbde2d320a4160446f013d731fa2bf8e383'
  if (await sha256File(join(import.meta.dirname, name)) !== expected) {
    throw new Error('米游差量补丁工具校验失败')
  }
  await mkdir(destination, { recursive: true })
  for (const file of [name, 'KevinPatch.NOTICE.txt']) {
    await copyFile(join(import.meta.dirname, file), join(destination, file))
  }
}
