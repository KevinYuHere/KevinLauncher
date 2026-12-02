import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function syncSdk(source,website) {
  const dest=join(website,'assets','downloads')
  const content=join(website,'content','creator')
  await Promise.all([mkdir(content,{recursive:true}),mkdir(dest,{recursive:true})])
  for(const name of ['KevinLauncher-Theme-SDK.zip','official.frostcrown.kltheme','manifest.schema.json','parameters.schema.json','official.frostcrown','examples']){
    await cp(join(source,name),join(dest,name),{recursive:true})
  }
  for(const file of await readdir(join(source,'docs'))){
    if(!/^0[1-6]-.+\.md$/.test(file))continue
    const text=await readFile(join(source,'docs',file),'utf8')
    const body=text.replace(/\]\(\.\.\//g,'](../assets/downloads/').replace(/\]\((0[1-6])-[^)]+\.md\)/g,'](./$1-sdk.md)')
    await writeFile(join(content,file.slice(0,2)+'-sdk.md'),body)
  }
}
if(import.meta.main){
  if(!process.argv[2])throw Error('Pass the local theme-sdk directory')
  await syncSdk(resolve(process.argv[2]),fileURLToPath(new URL('../',import.meta.url)))
}
