import { directoriesOverlap, programDataOverlap } from '@shared/paths'

export interface ProgramCandidate {
  readonly dir: string
  readonly source: string
}

export interface DataCandidate {
  readonly current: string
  readonly target: string
}

/** Inputs are the independently resolved real paths. Validate them as a
 * single layout before the caller may close a process or stage any file. */
export function planInstallation({ dir, source }: ProgramCandidate, { current, target }: DataCandidate) {
  if (programDataOverlap(dir, target, current)) {
    throw new Error('用户数据目录不能与安装目录相同，也不能互相包含')
  }
  if (directoriesOverlap(dir, source)) throw new Error('安装目录与安装包暂存目录不能互相包含')
  const moving = current.toLowerCase() !== target.toLowerCase()
  if (moving && directoriesOverlap(current, target)) throw new Error('新旧数据目录不能互相包含')
  return { dir, source, current, target, moving } as const
}

/** A settings move has no staging source. The move service still checks
 * the current data root at commit, after other writers have drained. */
export function planDataMove(program: string, target: string): string {
  if (programDataOverlap(program, target)) throw new Error('数据目录不能与程序目录相同，也不能互相包含')
  return target
}
