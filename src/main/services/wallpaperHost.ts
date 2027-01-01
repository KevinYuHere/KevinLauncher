import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import catalog from '@shared/wallpaperModelAssets.json'

export const WALLPAPER_HOST_PROTOCOL = 3

/** The startup prompt only needs cheap metadata. Full hash checks happen at install/update time. */
export async function wallpaperHostPresent(resources: string): Promise<boolean> {
  const directory=join(resources,'wallpaper-models')
  try {
    if(!(await lstat(directory)).isDirectory()) return false
    const result=await Promise.all(Object.entries(catalog).map(async([name,spec])=>{
      const st=await lstat(join(directory,name))
      return st.isFile() && st.size===spec.size
    }))
    return result.every(Boolean)
  } catch { return false }
}
