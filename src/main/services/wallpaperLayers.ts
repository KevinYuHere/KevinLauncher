/**
 * Validate the three PNG layers produced by the wallpaper workbench or by the
 * one-time upgrade migration. Keeping this in one service prevents the normal
 * editor and the migration from accepting different image shapes.
 */
export function validateWallpaperPngLayers(layers: unknown): Buffer[] {
  if (!Array.isArray(layers) || layers.length !== 3) throw new Error('无法保存壁纸图层')
  let dimensions = ''
  return layers.map((layer) => {
    if (!(layer instanceof Uint8Array) || layer.length < 33 || layer.length > 64 * 1024 * 1024) {
      throw new Error('图片大小超出范围')
    }
    const data = Buffer.from(layer.buffer, layer.byteOffset, layer.byteLength)
    const width = data.readUInt32BE(16)
    const height = data.readUInt32BE(20)
    if (
      data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      data.readUInt32BE(8) !== 13 ||
      data.toString('ascii', 12, 16) !== 'IHDR' ||
      width * height > 16 * 1024 * 1024 ||
      !width ||
      !height ||
      width > 8192 ||
      height > 8192 ||
      (dimensions && dimensions !== width + 'x' + height)
    ) {
      throw new Error('壁纸图层格式不符')
    }
    dimensions = width + 'x' + height
    return data
  })
}
