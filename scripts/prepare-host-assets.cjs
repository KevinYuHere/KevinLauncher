module.exports = async function beforePack(context) {
  const { ensureWallpaperModelAssets } = await import('./prepare-wallpaper-models.mjs')
  await ensureWallpaperModelAssets(context.packager.info.projectDir, { download: true })
}
