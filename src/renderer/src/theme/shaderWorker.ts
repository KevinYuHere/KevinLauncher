type Init = { type: 'init'; canvas: OffscreenCanvas; source: string; custom: Record<string, number | string> }
type Message =
  | Init
  | { type: 'texture'; name: 'u_normal' | 'u_backdrop'; image: ImageBitmap }
  | {
      type: 'draw'
      w: number
      h: number
      time: number
      cursor: number[]
      origin: number[]
      progress: number
      brand: number[]
    }
let gl: WebGL2RenderingContext | null = null,
  program: WebGLProgram | null = null,
  slow = 0
const uniforms = new Map<string, WebGLUniformLocation | null>()
let timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null
let pending: WebGLQuery | null = null
const textures = new Map<string, WebGLTexture>()
function cssRgb(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
}
function init(msg: Init) {
  gl = msg.canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: false,
    antialias: false,
    depth: false
  })
  if (!gl) throw Error('这台设备没有可用的 WebGL2')
  msg.canvas.addEventListener('webglcontextlost', () => self.postMessage({ error: '显卡上下文已丢失' }))
  const g = gl
  function shader(type: number, text: string) {
    const s = g.createShader(type)!
    g.shaderSource(s, text)
    g.compileShader(s)
    if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw Error(g.getShaderInfoLog(s) ?? '着色器编译失败')
    return s
  }
  program = g.createProgram()!
  const vs = shader(
    g.VERTEX_SHADER,
    `#version 300 es
out vec2 v_uv;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);v_uv=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`
  )
  if(Object.entries(msg.custom).some(([key,value])=>!/^u_custom_[a-zA-Z0-9_]{1,32}$/.test(key)||
    !(typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&/^#[a-f\d]{6}$/i.test(value)))) throw Error('着色器参数无效')
  const custom = Object.entries(msg.custom)
    .map(([id, value]) => 'uniform ' + (typeof value === 'number' ? 'float' : 'vec3') + ' ' + id + ';')
    .join('\n')
  const fs = shader(
    g.FRAGMENT_SHADER,
    `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform float u_time,u_progress;
uniform vec2 u_resolution,u_cursor,u_origin;
uniform vec3 u_brand;
uniform sampler2D u_backdrop,u_normal;
${custom}
#line 1
${msg.source}`
  )
  g.attachShader(program, vs)
  g.attachShader(program, fs)
  g.linkProgram(program)
  if (!g.getProgramParameter(program, g.LINK_STATUS))
    throw Error(g.getProgramInfoLog(program) ?? '着色器无法链接')
  g.deleteShader(vs)
  g.deleteShader(fs)
  g.useProgram(program)
  for (const name of [
    'u_time',
    'u_progress',
    'u_resolution',
    'u_cursor',
    'u_origin',
    'u_brand',
    'u_backdrop',
    'u_normal',
    ...Object.keys(msg.custom)
  ]) {
    uniforms.set(name, g.getUniformLocation(program, name))
  }
  for (const [id, v] of Object.entries(msg.custom)) {
    const loc = uniforms.get(id) ?? null
    if (typeof v === 'number') g.uniform1f(loc, v)
    else g.uniform3fv(loc, cssRgb(v))
  }
  for (const [i, key] of ['u_backdrop', 'u_normal'].entries()) {
    const tex = g.createTexture()!
    textures.set(key, tex)
    g.activeTexture(g.TEXTURE0 + i)
    g.bindTexture(g.TEXTURE_2D, tex)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE)
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE)
    g.texImage2D(
      g.TEXTURE_2D,
      0,
      g.RGBA,
      1,
      1,
      0,
      g.RGBA,
      g.UNSIGNED_BYTE,
      new Uint8Array(i ? [128, 128, 255, 255] : [41, 63, 82, 255])
    )
    g.uniform1i(uniforms.get(key) ?? null, i)
  }
  timer = g.getExtension('EXT_disjoint_timer_query_webgl2')
}
self.onmessage = (event: MessageEvent<Message>) => {
  try {
    const msg = event.data
    if (msg.type === 'init') {
      init(msg)
      self.postMessage({ ready: true })
      return
    }
    if (!gl || !program) return
    const g = gl
    if (msg.type === 'texture') {
      g.activeTexture(msg.name === 'u_backdrop' ? g.TEXTURE0 : g.TEXTURE1)
      g.bindTexture(g.TEXTURE_2D, textures.get(msg.name)!)
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, msg.image)
      msg.image.close()
      return
    }
    const start = performance.now(),
      canvas = g.canvas as OffscreenCanvas
    if (canvas.width !== msg.w || canvas.height !== msg.h) {
      canvas.width = msg.w
      canvas.height = msg.h
    }
    g.viewport(0, 0, msg.w, msg.h)
    g.uniform1f(uniforms.get('u_time') ?? null, msg.time)
    g.uniform1f(uniforms.get('u_progress') ?? null, msg.progress)
    g.uniform2f(uniforms.get('u_resolution') ?? null, msg.w, msg.h)
    g.uniform2fv(uniforms.get('u_cursor') ?? null, msg.cursor)
    g.uniform2fv(uniforms.get('u_origin') ?? null, msg.origin)
    g.uniform3fv(uniforms.get('u_brand') ?? null, msg.brand)
    let gpu = 0
    if (timer && pending && g.getQueryParameter(pending, g.QUERY_RESULT_AVAILABLE)) {
      if (!g.getParameter(timer.GPU_DISJOINT_EXT))
        gpu = Number(g.getQueryParameter(pending, g.QUERY_RESULT)) / 1e6
      g.deleteQuery(pending)
      pending = null
    }
    const query = timer && !pending ? g.createQuery() : null
    if (query) g.beginQuery(timer!.TIME_ELAPSED_EXT, query)
    g.drawArrays(g.TRIANGLES, 0, 3)
    g.flush()
    if (query) {
      g.endQuery(timer!.TIME_ELAPSED_EXT)
      pending = query
    }
    const ms = Math.max(gpu, performance.now() - start)
    slow = ms > 25 ? slow + 1 : 0
    if (ms > 100 || slow >= 5) throw Error('主题渲染超出单帧时间预算，已恢复默认外观')
    self.postMessage({ ms })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
