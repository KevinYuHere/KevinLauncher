import { describe, expect, it } from 'vitest'
import { planDataMove, planInstallation } from '../src/main/services/deploymentPlan'

const program = { dir: 'C:/安装/Launcher', source: 'C:/Temp/Installer' }
const data = { current: 'D:/旧 数据', target: 'D:/新 数据' }

describe('deployment plan', () => {
  it('keeps resolved path spelling and treats different casing as the same data root', () => {
    const same = { ...data, target: 'd:/旧 数据' }
    expect(planInstallation(program, same)).toEqual({ ...program, ...same, moving: false })
    expect(planInstallation(program, data)).toEqual({ ...program, ...data, moving: true })
  })

  it.each(['current', 'target'] as const)('protects the %s directory even if staging also overlaps', key => {
    const unsafe = { ...program, source: program.dir + '/temp' }
    expect(() => planInstallation(unsafe, { ...data, [key]: 'c:/安装/LAUNCHER/data' })).toThrow('用户数据目录')
  })

  it('reports staging before an overlapping data move', () => {
    const nested = { ...data, target: data.current + '/new' }
    expect(() => planInstallation({ ...program, source: 'C:/安装' }, nested)).toThrow('安装包暂存目录')
    expect(() => planInstallation(program, nested)).toThrow('新旧数据目录')
  })

  it('rejects containment in either direction but permits siblings sharing a prefix', () => {
    for (const target of ['C:/安装', program.dir, program.dir + '/data']) {
      expect(() => planDataMove(program.dir, target)).toThrow('数据目录不能与程序目录')
    }
    expect(planDataMove(program.dir, program.dir + 'Data')).toBe(program.dir + 'Data')
  })
})
