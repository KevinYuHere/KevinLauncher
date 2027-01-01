import {
  buildFractureShards,
  fractureRandom,
  launchOriginFromElement,
  launchOriginFromPoint,
  reanchorLaunchOrigin,
  type FractureShard,
  type LaunchTransitionOrigin,
  type LaunchTransitionViewport
} from '@shared/launchTransition'
import { boundThemeValues } from '@shared/themeParameters'
import type {
  ThemeParamValue,
  ThemePack,
  ThemeTransition
} from '@shared/themePack'
import { visualError } from './shaderSurface'

export interface FreezeShatterLaunchOptions {
  layer: HTMLElement
  pack: ThemePack
  transition: ThemeTransition
  params: Record<string, ThemeParamValue>
  /** The clicked control; it is re-measured after a window resize. */
  source: Element | null
  /** Normalised bottom-left point used when the source has gone away. */
  fallbackPoint: readonly [number, number] | null
  captureFrame?: () => Promise<string | null>
  /** A test seam; production uses a clock-derived seed. */
  seed?: number
  onPhase?: (phase: 'freeze' | 'shatter') => void
  /** Called once if the runtime cannot continue. The launch itself must finish. */
  onFailure: () => void
}

export interface FreezeShatterLaunch {
  stop(): void
  origin(): LaunchTransitionOrigin
}

const CAPTURE_TIMEOUT_MS = 420
const MAX_DPR = 2
const FULL_VERTEX = `#version 300 es
layout(location=0) in vec2 a_pos;
out vec2 v_uv;
void main(){ v_uv=a_pos*0.5+0.5; gl_Position=vec4(a_pos,0.0,1.0); }`

const PAGE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_page;
uniform float u_freeze;
uniform float u_opacity;
uniform vec3 u_tint;
uniform vec2 u_resolution,u_origin;
void main(){
  vec3 page=texture(u_page,v_uv).rgb;
  float p=clamp(u_freeze,0.0,1.0);
  vec3 cold=page*vec3(0.78,0.90,1.04)+u_tint*(0.015+0.065*p);
  cold=mix(cold,cold*vec3(0.72,0.86,1.05),p*0.42);
  vec2 aspect=vec2(u_resolution.x/u_resolution.y,1.0);
  float reach=length(max(u_origin,1.0-u_origin)*aspect);
  float front=mix(-0.06,reach+0.16,p);
  float frozen=1.0-smoothstep(front-0.12,front+0.10,length((v_uv-u_origin)*aspect));
  outColor=vec4(mix(page,cold,frozen),clamp(u_opacity,0.0,1.0));
}`

const SHARD_VERTEX = `#version 300 es
layout(location=0) in vec2 a_pos;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec4 a_meta;
layout(location=3) in vec2 a_center;
uniform vec2 u_resolution;
uniform vec2 u_origin;
uniform float u_shatter;
uniform float u_side;
uniform float u_orbit;
out vec2 v_uv;
out float v_alpha;
out float v_depth;
out float v_shade;
out float v_side;
void main(){
  vec2 c=a_center;
  vec2 delta=c-u_origin;
  float radius=length(delta);
  vec2 direction=radius>0.001?delta/radius:vec2(0.0,-1.0);
  float local=clamp((u_shatter-a_meta.y*0.23)/0.77,0.0,1.0);
  float ease=local*local*(3.0-2.0*local);
  float depth=clamp(a_meta.z,0.0,1.0);
  float push=(radius*1.05+u_resolution.x*0.16)*ease*(0.55+0.55*depth);
  vec2 motion=direction*push;
  if(u_orbit>.5) {
    float turn=ease*(.64+.32*depth);
    motion=vec2(cos(turn)*delta.x-sin(turn)*delta.y,sin(turn)*delta.x+cos(turn)*delta.y)*(1.0+ease*.75)-delta;
  }
  motion.x+=direction.x*u_resolution.x*0.13*ease*depth;
  motion.y+=u_resolution.y*(0.20+0.34*depth)*ease*ease;
  float rotation=a_meta.x*ease*(0.6+0.8*depth);
  float cs=cos(rotation), sn=sin(rotation);
  vec2 localPoint=a_pos-c;
  vec2 rotated=vec2(cs*localPoint.x-sn*localPoint.y,sn*localPoint.x+cs*localPoint.y);
  float scale=1.0+ease*(0.10+0.38*depth);
  rotated.x*=1.0-ease*(.18+.38*depth);
  vec2 wall=vec2(-.49,1.0)*(4.0+9.0*depth)*smoothstep(0.0,.34,local);
  vec2 point=c+motion+rotated*scale+wall*u_side;
  vec2 clip=point/u_resolution*2.0-1.0;
  gl_Position=vec4(clip.x,-clip.y,0.0,1.0);
  v_uv=a_uv;
  v_alpha=1.0-smoothstep(0.70,1.0,ease)*0.86;
  v_depth=depth;
  v_shade=a_meta.w;
  v_side=u_side;
}`

const SHARD_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_alpha;
in float v_depth;
in float v_shade;
in float v_side;
out vec4 outColor;
uniform sampler2D u_page;
uniform vec3 u_tint;
void main(){
  vec3 page=texture(u_page,v_uv).rgb;
  vec3 ice=mix(page,page*vec3(0.74,0.91,1.08)+u_tint*0.18,0.18+0.14*v_depth);
  float shade=0.70+0.34*v_shade+0.12*v_depth;
  vec3 wall=mix(vec3(.24,.44,.64),vec3(.069,.16,.31),v_side)*(.76+.24*v_depth);
  outColor=vec4(v_side>.001?wall:ice*shade,clamp(v_alpha,0.0,1.0));
}`

const EDGE_FRAGMENT = `#version 300 es
precision highp float;
out vec4 outColor;
uniform vec3 u_tint;
uniform float u_shatter;
void main(){
  float alpha=0.30+0.34*(1.0-clamp(u_shatter,0.0,1.0));
  outColor=vec4(mix(u_tint,vec3(0.80,0.96,1.0),0.55),alpha);
}`

const FROST_FALLBACK = `void main(){
  vec2 d=(v_uv-u_origin)*vec2(u_resolution.x/u_resolution.y,1.0);
  float radius=length(d);
  float p=clamp(u_progress,0.0,1.0);
  vec2 farCorner=max(u_origin,1.0-u_origin)*vec2(u_resolution.x/u_resolution.y,1.0);
  float front=mix(-0.06,length(farCorner)+0.16,p);
  float spread=1.0-smoothstep(front-0.16,front+0.14,radius);
  float rim=exp(-30.0*abs(radius-front));
  float angle=atan(d.y,d.x);
  float rib=1.0-smoothstep(0.0,0.05,abs(fract(angle*1.9098593+0.5)-0.5));
  float grain=fract(sin(dot(floor(v_uv*vec2(280.0,170.0)),vec2(12.9898,78.233)))*43758.5453);
  vec3 ice=mix(vec3(0.02,0.10,0.18),vec3(0.58,0.88,1.0),0.30+0.48*rib);
  float alpha=clamp((spread*(0.18+0.52*rib)+rim*0.68)*(0.55+0.40*p)+spread*p*0.10,0.0,0.94);
  outColor=vec4(mix(texture(u_backdrop,v_uv).rgb,ice,0.25+0.40*rib),alpha);
}`

const FROST_WRAPPER = (source: string, custom: Record<string, number | string>): string => {
  const declarations = Object.entries(custom)
    .map(([name, value]) => `uniform ${typeof value === 'number' ? 'float' : 'vec3'} ${name};`)
    .join('\n')
  return `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform float u_time,u_progress;
uniform vec2 u_resolution,u_cursor,u_origin;
uniform vec3 u_brand;
uniform sampler2D u_backdrop,u_normal;
${declarations}
#line 1
${source}`
}

const cssColor = (hex: string): [number, number, number] => {
  const match = /^#?([0-9a-f]{6})/i.exec(hex.trim())
  if (!match) return [0.043, 0.23, 0.34]
  const value = parseInt(match[1], 16)
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function link(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource)
  if (!vertex || !fragment) {
    if (vertex) gl.deleteShader(vertex)
    if (fragment) gl.deleteShader(fragment)
    return null
  }
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    return null
  }
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  return program
}

function uniforms(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  names: readonly string[]
): Record<string, WebGLUniformLocation | null> {
  return Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]))
}

function customThemeUniforms(
  pack: ThemePack,
  params: Record<string, ThemeParamValue>
): Record<string, number | string> {
  const result: Record<string, number | string> = { u_custom_frost: 0.18, u_custom_refraction: 0.6 }
  for (const scope of ['theme', 'transition.launch']) {
    for (const [name, value] of Object.entries(boundThemeValues(pack, scope, 'uniform', params))) {
      if (!/^u_custom_[a-zA-Z0-9_]{1,32}$/.test(name)) continue
      if (typeof value === 'number' && Number.isFinite(value)) result[name] = value
      else if (typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)) result[name] = value
    }
  }
  return result
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null)
    }, milliseconds)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

function decodeImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image()
    image.decoding = 'async'
    image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = url
  })
}

const fallbackPlate = (tint: [number, number, number]): HTMLCanvasElement => {
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 540
  const context = canvas.getContext('2d')
  if (context) {
    const gradient = context.createRadialGradient(480, 300, 10, 480, 300, 700)
    gradient.addColorStop(0, `rgba(${Math.round(tint[0] * 255)},${Math.round(tint[1] * 255)},${Math.round(tint[2] * 255)},0.92)`)
    gradient.addColorStop(0.58, '#061521')
    gradient.addColorStop(1, '#02070e')
    context.fillStyle = gradient
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.strokeStyle = 'rgba(166,224,255,.22)'
    context.lineWidth = 1
    for (let index = 0; index < 42; index++) {
      const angle = (index / 42) * Math.PI * 2 + (index % 3) * 0.16
      context.beginPath()
      context.moveTo(480, 300)
      context.lineTo(480 + Math.cos(angle) * 900, 300 + Math.sin(angle) * 900)
      context.stroke()
    }
  }
  return canvas
}

function wallpaperPlate(tint: [number, number, number]): Promise<TexImageSource | null> {
  const direct = document.querySelector<HTMLImageElement>('.bg-layer')
  const url = direct?.currentSrc || direct?.src
  if (url && direct?.naturalWidth) {
    return decodeImage(url).then((image) => image ?? fallbackPlate(tint))
  }
  return Promise.resolve(fallbackPlate(tint))
}

export function effectiveFreezeTransition(_pack:ThemePack, transition:ThemeTransition, _params:Record<string,ThemeParamValue>) {
  // Freeze-shatter is a host runtime shared by any package that declares it;
  // the package's transition timing is its composition. No pack-specific
  // override remains.
  return transition
}

export function startFreezeShatter(options: FreezeShatterLaunchOptions): FreezeShatterLaunch {
  const layer = options.layer
  const canvas = document.createElement('canvas')
  canvas.className = 'kl-freeze-canvas'
  canvas.ariaHidden = 'true'
  layer.append(canvas)

  const viewport: LaunchTransitionViewport = {
    width: Math.max(2, window.innerWidth),
    height: Math.max(2, window.innerHeight)
  }
  let origin =
    launchOriginFromElement(options.source, viewport) ??
    launchOriginFromPoint(options.fallbackPoint, viewport)
  const tint = cssColor(options.transition.tint ?? '#0B3A57')
  const freezeMs = Math.max(120, Number(options.transition.freezeMs ?? 680))
  const shatterMs = Math.max(160, Number(options.transition.shatterMs ?? 970))
  const shardCount = Math.max(16, Math.min(160, Math.round(options.transition.shards ?? 96)))
  const started = performance.now()
  let phase: 'freeze' | 'shatter' = 'freeze'
  let stopped = false
  let failed = false
  let raf = 0
  let sourceReady = false
  let shatterAt = started + freezeMs
  let geometry: ReturnType<typeof buildFractureShards> = []
  let gl: WebGL2RenderingContext | null = null
  let pageProgram: WebGLProgram | null = null
  let frostProgram: WebGLProgram | null = null
  let shardProgram: WebGLProgram | null = null
  let edgeProgram: WebGLProgram | null = null
  let quadBuffer: WebGLBuffer | null = null
  let shardBuffer: WebGLBuffer | null = null
  let edgeBuffer: WebGLBuffer | null = null
  let shardVao: WebGLVertexArrayObject | null = null
  let edgeVao: WebGLVertexArrayObject | null = null
  let pageTexture: WebGLTexture | null = null
  let blankTexture: WebGLTexture | null = null
  let quadLocations: Record<string, WebGLUniformLocation | null> = {}
  let frostLocations: Record<string, WebGLUniformLocation | null> = {}
  let shardLocations: Record<string, WebGLUniformLocation | null> = {}
  let edgeLocations: Record<string, WebGLUniformLocation | null> = {}
  const custom = customThemeUniforms(options.pack, options.params)
  const customLocations: Record<string, WebGLUniformLocation | null> = {}
  const seed = options.seed ?? ((Math.floor(started) ^ (origin.px * 997) ^ (origin.py * 991)) >>> 0)
  const motion = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null
  let resizeFrame = 0
  let captureTimer = 0
  const cleanupTasks: Array<() => void> = []

  const applyOrigin = (): void => {
    layer.style.setProperty('--kl-launch-x', `${origin.px.toFixed(2)}px`)
    layer.style.setProperty('--kl-launch-y', `${origin.py.toFixed(2)}px`)
    layer.dataset.klLaunchX = origin.x.toFixed(5)
    layer.dataset.klLaunchY = origin.y.toFixed(5)
    layer.dataset.klLaunchPx = origin.px.toFixed(2)
    layer.dataset.klLaunchPy = origin.py.toFixed(2)
  }

  const fail = (message: string): void => {
    if (stopped || failed) return
    failed = true
    visualError(options.pack.manifest.name + ' · 启动转场 · ' + message)
    stop()
    options.onFailure()
  }

  function setPhase(next: 'freeze' | 'shatter'): void {
    if (phase === next) return
    phase = next
    layer.dataset.klLaunchPhase = next
    options.onPhase?.(next)
  }

  function resize(): void {
    if (stopped) return
    viewport.width = Math.max(2, window.innerWidth)
    viewport.height = Math.max(2, window.innerHeight)
    origin = reanchorLaunchOrigin(origin, options.source, viewport)
    applyOrigin()
    if (gl) {
      const dpr = Math.min(MAX_DPR, Math.max(1, window.devicePixelRatio || 1))
      const width = Math.max(1, Math.round(viewport.width * dpr))
      const height = Math.max(1, Math.round(viewport.height * dpr))
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
        gl.viewport(0, 0, width, height)
      }
    }
    if (phase === 'shatter') buildGeometry()
  }

  function onResize(): void {
    if (resizeFrame) return
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0
      resize()
    })
  }

  function buildGeometry(): void {
    if (!gl) return
    geometry = buildFractureShards(viewport, {x:origin.px,y:origin.py}, shardCount, fractureRandom(seed))
    const shardData: number[] = []
    const edgeData: number[] = []
    const append = (target: number[], point: { x: number; y: number }, shard: FractureShard): void => {
      target.push(
        point.x,
        point.y,
        point.x / viewport.width,
        1 - point.y / viewport.height,
        shard.angle,
        shard.delay,
        shard.depth,
        shard.shade,
        shard.center.x,
        shard.center.y
      )
    }
    for (const shard of geometry) {
      for (let index = 0; index < shard.points.length; index++) {
        const current = shard.points[index]
        const next = shard.points[(index + 1) % shard.points.length]
        append(shardData, shard.center, shard)
        append(shardData, current, shard)
        append(shardData, next, shard)
        append(edgeData, current, shard)
        append(edgeData, next, shard)
      }
    }
    if (!shardData.length) {
      fail('无法生成碎裂几何')
      return
    }
    if (!shardBuffer) shardBuffer = gl.createBuffer()
    if (!edgeBuffer) edgeBuffer = gl.createBuffer()
    if (!shardVao) shardVao = gl.createVertexArray()
    if (!edgeVao) edgeVao = gl.createVertexArray()
    if (!shardBuffer || !edgeBuffer || !shardVao || !edgeVao) {
      fail('无法创建碎裂缓冲')
      return
    }
    gl.bindVertexArray(shardVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, shardBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(shardData), gl.STATIC_DRAW)
    const stride = 10 * Float32Array.BYTES_PER_ELEMENT
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT)
    gl.enableVertexAttribArray(2)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 4 * Float32Array.BYTES_PER_ELEMENT)
    gl.enableVertexAttribArray(3)
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 8 * Float32Array.BYTES_PER_ELEMENT)
    gl.bindVertexArray(edgeVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(edgeData), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.enableVertexAttribArray(1)
    gl.enableVertexAttribArray(2)
    gl.enableVertexAttribArray(3)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 4 * Float32Array.BYTES_PER_ELEMENT)
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 8 * Float32Array.BYTES_PER_ELEMENT)
    gl.bindVertexArray(null)
    layer.dataset.klLaunchShards = String(geometry.length)
  }

  function uploadPage(source: TexImageSource, width: number, height: number): void {
    if (!gl || !pageTexture || stopped) return
    gl.bindTexture(gl.TEXTURE_2D, pageTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    } catch {
      fail('无法上传冻结画面')
      return
    }
    sourceReady = true
    layer.dataset.klLaunchSource = width + 'x' + height
    if (performance.now() > shatterAt) shatterAt = performance.now() + 80
  }

  function sourceSize(source: TexImageSource): { width: number; height: number } {
    if (source instanceof HTMLImageElement) return { width: source.naturalWidth, height: source.naturalHeight }
    if (source instanceof HTMLCanvasElement) return { width: source.width, height: source.height }
    if (source instanceof HTMLVideoElement) return { width: source.videoWidth, height: source.videoHeight }
    return { width: 960, height: 540 }
  }

  function loadSource(): void {
    if (stopped) return
    const capture = options.captureFrame
    if (capture) {
      let request: Promise<string | null>
      try {
        request = Promise.resolve(capture()).catch(() => null)
      } catch {
        request = Promise.resolve(null)
      }
      const attempt = withTimeout(request, CAPTURE_TIMEOUT_MS)
      void attempt.then(async (url) => {
        if (stopped) return
        if (url) {
          const image = await decodeImage(url)
          if (image && !stopped) {
            const size = sourceSize(image)
            uploadPage(image, size.width, size.height)
            return
          }
        }
        const fallback = await wallpaperPlate(tint)
        if (!fallback || stopped || sourceReady) return
        const size = sourceSize(fallback)
        uploadPage(fallback, size.width, size.height)
      })
    } else {
      void wallpaperPlate(tint).then((fallback) => {
        if (!fallback || stopped) return
        const size = sourceSize(fallback)
        uploadPage(fallback, size.width, size.height)
      })
    }
  }

  function drawQuad(program: WebGLProgram): void {
    if (!gl || !quadBuffer) return
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  function drawFreeze(progress: number, elapsed: number): void {
    if (!gl || !pageProgram || !frostProgram) return
    gl.disable(gl.BLEND)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (sourceReady) {
      gl.useProgram(pageProgram)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, pageTexture)
      const pageU = quadLocations
      gl.uniform1i(pageU.u_page ?? null, 0)
      gl.uniform1f(pageU.u_freeze ?? null, Math.pow(progress, 1.22))
      gl.uniform1f(pageU.u_opacity ?? null, 1)
      gl.uniform2f(pageU.u_resolution, viewport.width, viewport.height)
      gl.uniform2f(pageU.u_origin, origin.x, origin.y)
      gl.uniform3f(pageU.u_tint ?? null, tint[0], tint[1], tint[2])
      drawQuad(pageProgram)
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(frostProgram)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, sourceReady ? pageTexture : blankTexture)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, blankTexture)
    const u = frostLocations
    gl.uniform1i(u.u_backdrop ?? null, 0)
    gl.uniform1i(u.u_normal ?? null, 1)
    gl.uniform1f(u.u_time ?? null, elapsed / 1000)
    gl.uniform1f(u.u_progress ?? null, progress)
    gl.uniform2f(u.u_resolution ?? null, viewport.width, viewport.height)
    gl.uniform2f(u.u_cursor ?? null, 0.5, 0.5)
    gl.uniform2f(u.u_origin ?? null, origin.x, origin.y)
    gl.uniform3f(u.u_brand ?? null, tint[0], tint[1], tint[2])
    for (const [name, value] of Object.entries(custom)) {
      const location = customLocations[name] ?? null
      if (typeof value === 'number') gl.uniform1f(location, value)
      else {
        const color = cssColor(value)
        gl.uniform3f(location, color[0], color[1], color[2])
      }
    }
    drawQuad(frostProgram)
  }

  function drawShatter(progress: number): void {
    if (!gl || !shardProgram || !edgeProgram || !shardVao || !edgeVao) return
    gl.disable(gl.BLEND)
    gl.clearColor(tint[0] * 0.09, tint[1] * 0.11, tint[2] * 0.14, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    if (sourceReady && pageProgram && progress < 0.22) {
      gl.useProgram(pageProgram)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, pageTexture)
      gl.uniform1i(quadLocations.u_page ?? null, 0)
      gl.uniform1f(quadLocations.u_freeze ?? null, 1)
      gl.uniform1f(quadLocations.u_opacity ?? null, 1 - progress / 0.22)
      gl.uniform2f(quadLocations.u_resolution, viewport.width, viewport.height)
      gl.uniform2f(quadLocations.u_origin, origin.x, origin.y)
      gl.uniform3f(quadLocations.u_tint ?? null, tint[0], tint[1], tint[2])
      drawQuad(pageProgram)
    }
    gl.useProgram(shardProgram)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, pageTexture)
    const su = shardLocations
    gl.uniform1i(su.u_page ?? null, 0)
    gl.uniform3f(su.u_tint ?? null, tint[0], tint[1], tint[2])
    gl.uniform2f(su.u_resolution ?? null, viewport.width, viewport.height)
    gl.uniform2f(su.u_origin ?? null, origin.px, origin.py)
    gl.uniform1f(su.u_shatter ?? null, progress)
    gl.uniform1f(su.u_orbit ?? null, 0)
    gl.uniform1f(su.u_side ?? null, 0)
    gl.bindVertexArray(shardVao)
    gl.drawArrays(gl.TRIANGLES, 0, shardVertexCount())
    gl.useProgram(edgeProgram)
    gl.uniform3f(edgeLocations.u_tint ?? null, tint[0], tint[1], tint[2])
    gl.uniform1f(edgeLocations.u_shatter ?? null, progress)
    gl.uniform1f(edgeLocations.u_orbit ?? null, 0)
    gl.uniform2f(edgeLocations.u_resolution ?? null, viewport.width, viewport.height)
    gl.uniform2f(edgeLocations.u_origin ?? null, origin.px, origin.py)
    gl.bindVertexArray(edgeVao)
    gl.drawArrays(gl.LINES, 0, edgeVertexCount())
    gl.bindVertexArray(null)
  }

  function shardVertexCount(): number {
    return geometry.reduce((total, shard) => total + shard.points.length * 3, 0)
  }

  function edgeVertexCount(): number {
    return geometry.reduce((total, shard) => total + shard.points.length * 2, 0)
  }

  function frame(now: number): void {
    raf = 0
    if (stopped) return
    if (phase === 'freeze' && now >= shatterAt && sourceReady) {
      setPhase('shatter')
      buildGeometry()
    }
    if (phase === 'freeze') {
      const progress = clamp01((now - started) / freezeMs)
      drawFreeze(progress, now - started)
      layer.dataset.klLaunchElapsed = (now - started).toFixed(1)
      if (!stopped) raf = requestAnimationFrame(frame)
      return
    }
    const progress = clamp01((now - shatterAt) / shatterMs)
    drawShatter(progress)
    layer.dataset.klLaunchElapsed = (now - started).toFixed(1)
    layer.dataset.klLaunchShatter = progress.toFixed(4)
    if (progress < 1 && !stopped) raf = requestAnimationFrame(frame)
  }

  function stop(): void {
    if (stopped) return
    stopped = true
    if (resizeFrame) cancelAnimationFrame(resizeFrame)
    if (raf) cancelAnimationFrame(raf)
    window.clearTimeout(captureTimer)
    for (const cleanup of cleanupTasks.splice(0)) cleanup()
    if (gl) {
      for (const program of [pageProgram, frostProgram, shardProgram, edgeProgram])
        if (program) gl.deleteProgram(program)
      for (const buffer of [quadBuffer, shardBuffer, edgeBuffer])
        if (buffer) gl.deleteBuffer(buffer)
      for (const vao of [shardVao, edgeVao]) if (vao) gl.deleteVertexArray(vao)
      for (const texture of [pageTexture, blankTexture]) if (texture) gl.deleteTexture(texture)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
    pageProgram = frostProgram = shardProgram = edgeProgram = null
    quadBuffer = shardBuffer = edgeBuffer = null
    shardVao = edgeVao = null
    pageTexture = blankTexture = null
    gl = null
    canvas.remove()
  }

  applyOrigin()
  layer.dataset.klLaunchPhase = phase
  layer.dataset.klLaunchRuntime = 'freeze-shatter'
  layer.dataset.klLaunchFreezeMs = String(freezeMs)
  layer.dataset.klLaunchShatterMs = String(shatterMs)
  layer.classList.add('kl-freeze-launch')

  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      depth: false,
      powerPreference: 'low-power'
    })
  } catch {
    gl = null
  }
  if (!gl) {
    fail('这台设备没有可用的 WebGL2')
    return { stop, origin: () => origin }
  }
  const context = gl
  canvas.width = Math.max(1, Math.round(viewport.width * Math.min(MAX_DPR, Math.max(1, window.devicePixelRatio || 1))))
  canvas.height = Math.max(1, Math.round(viewport.height * Math.min(MAX_DPR, Math.max(1, window.devicePixelRatio || 1))))
  context.viewport(0, 0, canvas.width, canvas.height)
  pageProgram = link(context, FULL_VERTEX, PAGE_FRAGMENT)
  const packShader = options.transition.shader ? options.pack.shaders[options.transition.shader] : undefined
  frostProgram = packShader ? link(context, FULL_VERTEX, FROST_WRAPPER(packShader, custom)) : null
  if (!frostProgram) {
    if (packShader) visualError(options.pack.manifest.name + ' · 启动转场着色器无法链接，使用内置霜层')
    frostProgram = link(context, FULL_VERTEX, FROST_WRAPPER(FROST_FALLBACK, custom))
  }
  shardProgram = link(context, SHARD_VERTEX, SHARD_FRAGMENT)
  edgeProgram = link(context, SHARD_VERTEX, EDGE_FRAGMENT)
  if (!pageProgram || !frostProgram || !shardProgram || !edgeProgram) {
    fail('转场着色器编译失败')
    return { stop, origin: () => origin }
  }
  quadBuffer = context.createBuffer()
  pageTexture = context.createTexture()
  blankTexture = context.createTexture()
  if (!quadBuffer || !pageTexture || !blankTexture) {
    fail('无法创建转场纹理')
    return { stop, origin: () => origin }
  }
  context.bindBuffer(context.ARRAY_BUFFER, quadBuffer)
  context.bufferData(
    context.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    context.STATIC_DRAW
  )
  for (const texture of [pageTexture, blankTexture]) {
    context.bindTexture(context.TEXTURE_2D, texture)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE)
  }
  context.bindTexture(context.TEXTURE_2D, blankTexture)
  context.texImage2D(context.TEXTURE_2D, 0, context.RGBA, 1, 1, 0, context.RGBA, context.UNSIGNED_BYTE,
    new Uint8Array([0, 0, 0, 0]))
  context.bindTexture(context.TEXTURE_2D, pageTexture)
  context.texImage2D(context.TEXTURE_2D, 0, context.RGBA, 1, 1, 0, context.RGBA, context.UNSIGNED_BYTE,
    new Uint8Array([10, 26, 38, 255]))

  quadLocations = uniforms(context, pageProgram, ['u_page', 'u_freeze', 'u_opacity', 'u_tint', 'u_resolution', 'u_origin'])
  frostLocations = uniforms(context, frostProgram, [
    'u_time', 'u_progress', 'u_resolution', 'u_cursor', 'u_origin', 'u_brand', 'u_backdrop', 'u_normal'
  ])
  shardLocations = uniforms(context, shardProgram, ['u_page', 'u_tint', 'u_resolution', 'u_origin', 'u_shatter','u_side','u_orbit'])
  edgeLocations = uniforms(context, edgeProgram, ['u_tint', 'u_resolution', 'u_origin', 'u_shatter','u_orbit'])
  for (const name of Object.keys(custom)) customLocations[name] = context.getUniformLocation(frostProgram, name)

  const onContextLost = (event: Event): void => {
    event.preventDefault()
    fail('显卡上下文已丢失')
  }
  canvas.addEventListener('webglcontextlost', onContextLost)
  cleanupTasks.push(() => canvas.removeEventListener('webglcontextlost', onContextLost))
  const onVisibility = (): void => {
    if (document.hidden) fail('窗口进入后台')
  }
  document.addEventListener('visibilitychange', onVisibility)
  cleanupTasks.push(() => document.removeEventListener('visibilitychange', onVisibility))
  window.addEventListener('resize', onResize, { passive: true })
  cleanupTasks.push(() => window.removeEventListener('resize', onResize))
  const onMotion = (): void => {
    if (motion?.matches) fail('已启用减少动态效果')
  }
  motion?.addEventListener('change', onMotion)
  cleanupTasks.push(() => motion?.removeEventListener('change', onMotion))
  captureTimer = window.setTimeout(() => {
    captureTimer = 0
    if (!sourceReady && !stopped) {
      // A capture that never resolves must not leave a transparent plate; the
      // wallpaper/procedural fallback still produces a real fracture.
      void wallpaperPlate(tint).then((fallback) => {
        if (!fallback || stopped || sourceReady) return
        const size = sourceSize(fallback)
        uploadPage(fallback, size.width, size.height)
      })
    }
  }, CAPTURE_TIMEOUT_MS)
  cleanupTasks.push(() => window.clearTimeout(captureTimer))
  if (document.hidden || motion?.matches) {
    fail(document.hidden ? '窗口不可见' : '已启用减少动态效果')
    return { stop, origin: () => origin }
  }
  loadSource()
  raf = requestAnimationFrame(frame)
  return { stop, origin: () => origin }
}
