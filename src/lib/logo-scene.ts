import {
  ACESFilmicToneMapping,
  CanvasTexture,
  CapsuleGeometry,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  Shape,
  WebGLRenderer,
  type Material,
} from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

/** What the app is doing; the logo moves to match. */
export type LogoMood = 'idle' | 'busy' | 'done' | 'error'

export type LogoScene = {
  setMood: (mood: LogoMood) => void
  /** One extra turn, for a click on the logo. */
  spin: () => void
  dispose: () => void
}

type Options = {
  /** Called after the first frame is drawn. */
  onReady?: () => void
  /** Called if the browser takes the WebGL context away. */
  onLost?: () => void
}

const TAU = Math.PI * 2

// The mark is the favicon in 3D: a tile with an arrow dropping onto a tray.
// Coordinates use the favicon's 32-unit grid (public/favicon.svg).
const UNIT = 0.05
const SIZE = 32 * UNIT
const CORNER = 8 * UNIT
const STROKE = 1.35 * UNIT // tube radius; the favicon's line is 2.5 units wide
const BEVEL = 0.075
const DEPTH = 0.22
const FRONT = DEPTH / 2 + BEVEL // z of the tile's front face

type Point = [number, number]
const at = (x: number, y: number): Point => [(x - 16) * UNIT, (16 - y) * UNIT]
const ARROW: Array<[Point, Point]> = [
  [at(16, 8), at(16, 20)],
  [at(11, 15), at(16, 20)],
  [at(21, 15), at(16, 20)],
]
const TRAY: [Point, Point] = [at(10, 24), at(22, 24)]

/** The mark takes the page's ink colour: dark on light, light on dark. */
const THEMES = {
  light: {
    tile: new Color('#0f0f0f'),
    glyph: new Color('#f4f4f4'),
    floor: new Color('#000000'),
    floorOpacity: 0.34,
    reflections: 0.6,
  },
  dark: {
    tile: new Color('#e8e8e8'),
    glyph: new Color('#151515'),
    floor: new Color('#ffffff'),
    floorOpacity: 0.09,
    reflections: 0.85,
  },
}

/**
 * Draws the animated logo into `container`. Throws if WebGL is unavailable,
 * so the caller can keep showing the flat logo.
 */
export function createLogoScene(container: HTMLElement, options: Options = {}): LogoScene {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'display:block;width:100%;height:100%'
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setClearColor(0x000000, 0)
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  container.append(canvas)

  // Studio reflections give the monochrome mark its depth.
  const scene = new Scene()
  const pmrem = new PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const environment = pmrem.fromScene(room, 0.04).texture
  room.dispose()
  scene.environment = environment

  const camera = new PerspectiveCamera(24, 1, 0.1, 50)
  camera.position.set(0, 0.5, 6.4)
  camera.lookAt(0, -0.14, 0)

  const key = new DirectionalLight(0xffffff, 1.4)
  key.position.set(2.5, 4, 5)
  const rim = new DirectionalLight(0xffffff, 1.1)
  rim.position.set(-4, 2, -3)
  scene.add(key, rim)

  const dark = () => document.documentElement.classList.contains('dark')
  let theme = dark() ? THEMES.dark : THEMES.light
  scene.environmentIntensity = theme.reflections

  const tileMaterial = new MeshPhysicalMaterial({
    color: theme.tile.clone(),
    roughness: 0.32,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  })
  const glyphMaterial = new MeshPhysicalMaterial({
    color: theme.glyph.clone(),
    roughness: 0.26,
    metalness: 0.15,
    clearcoat: 0.6,
    clearcoatRoughness: 0.15,
  })

  const tileGeometry = new ExtrudeGeometry(roundedSquare(SIZE - 2 * BEVEL, CORNER - BEVEL), {
    depth: DEPTH,
    bevelEnabled: true,
    bevelThickness: BEVEL,
    bevelSize: BEVEL,
    bevelSegments: 12,
    curveSegments: 48,
  })
  tileGeometry.center()
  const tile = new Mesh(tileGeometry, tileMaterial)

  // The same glyph on both faces, so a full turn never shows a blank back.
  const faces = [makeGlyph(glyphMaterial), makeGlyph(glyphMaterial)]
  faces[0].root.position.z = FRONT - 0.3 * STROKE
  faces[1].root.position.z = -(FRONT - 0.3 * STROKE)
  faces[1].root.rotation.y = Math.PI

  const pivot = new Group() // turns and tilts
  pivot.add(tile, ...faces.map((face) => face.root))
  const body = new Group() // floats, pops and shakes
  body.add(pivot)

  const floorTexture = softDisc()
  const floorMaterial = new MeshBasicMaterial({
    map: floorTexture,
    color: theme.floor.clone(),
    transparent: true,
    depthWrite: false,
    opacity: theme.floorOpacity,
  })
  const floor = new Mesh(new PlaneGeometry(2.4, 2.4), floorMaterial)
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -1.22
  scene.add(body, floor)

  // Motion state.
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const started = performance.now()
  const now = () => (performance.now() - started) / 1000
  let mood: LogoMood = 'idle'
  let lastPress = -10
  let nextPress = 1.2
  let spinAngle = 0
  let spinVelocity = 0
  let spinGoal = 0
  let popAt = -10
  let shakeAt = -10
  const pointer = { x: 0, y: 0 }
  const aim = { x: 0, y: 0 }

  function update(t: number, dt: number) {
    const still = reduceMotion.matches
    const motion = still ? 0 : 1
    const follow = (rate: number) => (still ? 1 : 1 - Math.exp(-dt * rate))

    // Colours glide to the current theme.
    tileMaterial.color.lerp(theme.tile, follow(8))
    glyphMaterial.color.lerp(theme.glyph, follow(8))
    floorMaterial.color.lerp(theme.floor, follow(8))
    scene.environmentIntensity += (theme.reflections - scene.environmentIntensity) * follow(8)

    aim.x += (pointer.x - aim.x) * follow(4)
    aim.y += (pointer.y - aim.y) * follow(4)

    // The arrow drops onto the tray: now and then, or quickly while busy.
    if (t >= nextPress) {
      lastPress = t
      nextPress = t + (mood === 'busy' ? 0.9 : 3.6)
    }
    const depth = motion * pressDepth(t - lastPress)
    const squash = Math.max(0, depth) ** 3
    for (const face of faces) {
      face.arrow.position.y = -0.085 * depth
      face.tray.position.y = face.trayY - 0.03 * squash
      face.tray.scale.y = 1 + 0.1 * squash
    }

    // Turns: steady while busy, then a spring to the next whole turn.
    if (still) {
      spinAngle = spinGoal
      spinVelocity = 0
    } else if (mood === 'busy') {
      spinVelocity += (2.6 - spinVelocity) * follow(3)
    } else {
      const stiffness = 20
      spinVelocity += ((spinGoal - spinAngle) * stiffness - spinVelocity * 2 * Math.sqrt(stiffness)) * dt
    }
    spinAngle += spinVelocity * dt

    pivot.rotation.y = spinAngle + motion * (Math.sin(t * 0.42) * 0.26 + aim.x * 0.5)
    pivot.rotation.x = -0.06 + motion * (Math.sin(t * 0.63) * 0.05 + aim.y * 0.32)

    const float = motion * Math.sin(t * 1.15) * 0.055
    const sincePop = t - popAt
    const pop = sincePop < 0.6 ? Math.sin((Math.PI * sincePop) / 0.6) * Math.exp(-sincePop * 2) : 0
    const sinceShake = t - shakeAt
    const shake = sinceShake < 1 ? Math.sin(sinceShake * 34) * Math.exp(-sinceShake * 5.5) : 0
    body.position.set(0.07 * shake * motion, float, 0)
    body.rotation.z = -0.1 * shake * motion
    body.scale.setScalar(1 + 0.08 * pop * motion)

    floor.scale.setScalar(1 - float * 1.4)
    floorMaterial.opacity += (theme.floorOpacity * (1 - float * 2.5) - floorMaterial.opacity) * follow(8)
  }

  // Rendering: every frame while on screen, once per change when motion is reduced.
  let frame = 0
  let last = now()
  let visible = true
  let readySent = false
  const animating = () => visible && !document.hidden && !reduceMotion.matches

  function tick() {
    frame = 0
    const t = now()
    const dt = Math.min(Math.max(t - last, 0), 1 / 30)
    last = t
    update(t, dt)
    renderer.render(scene, camera)
    if (!readySent) {
      readySent = true
      options.onReady?.()
    }
    if (animating()) frame = requestAnimationFrame(tick)
  }

  function wake() {
    if (frame) return
    last = now()
    frame = requestAnimationFrame(tick)
  }

  function resize() {
    const width = container.clientWidth
    const height = container.clientHeight
    if (!width || !height) return
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    wake()
  }

  function onPointerMove(event: PointerEvent) {
    const box = container.getBoundingClientRect()
    pointer.x = clamp((event.clientX - (box.left + box.width / 2)) / (window.innerWidth / 2))
    pointer.y = clamp((event.clientY - (box.top + box.height / 2)) / (window.innerHeight / 2))
  }
  function onPointerLeave() {
    pointer.x = 0
    pointer.y = 0
  }
  function onContextLost(event: Event) {
    event.preventDefault()
    options.onLost?.()
  }

  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    wake()
  })
  visibility.observe(container)
  const themeObserver = new MutationObserver(() => {
    theme = dark() ? THEMES.dark : THEMES.light
    wake()
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  document.documentElement.addEventListener('mouseleave', onPointerLeave)
  document.addEventListener('visibilitychange', wake)
  reduceMotion.addEventListener('change', wake)
  canvas.addEventListener('webglcontextlost', onContextLost)
  resize()
  wake()

  /** The next whole turn the spin can stop at without going backwards. */
  const nextTurn = () => Math.ceil((spinAngle + spinVelocity * 0.35) / TAU - 0.01) * TAU

  return {
    setMood(next) {
      if (next === mood) return
      const t = now()
      const wasBusy = mood === 'busy'
      mood = next
      if (next === 'busy') nextPress = Math.min(nextPress, t + 0.05)
      if (wasBusy) spinGoal = nextTurn()
      if (next === 'done') {
        // Coming out of a busy spin is celebration enough; otherwise turn once.
        if (!wasBusy) spinGoal = nextTurn() + TAU
        popAt = t
      }
      if (next === 'error') shakeAt = t
      wake()
    },
    spin() {
      spinGoal = nextTurn() + TAU
      wake()
    },
    dispose() {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      visibility.disconnect()
      themeObserver.disconnect()
      window.removeEventListener('pointermove', onPointerMove)
      document.documentElement.removeEventListener('mouseleave', onPointerLeave)
      document.removeEventListener('visibilitychange', wake)
      reduceMotion.removeEventListener('change', wake)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      scene.traverse((object) => {
        if (!(object instanceof Mesh)) return
        object.geometry.dispose()
        const materials: Material[] = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of materials) material.dispose()
      })
      floorTexture.dispose()
      environment.dispose()
      pmrem.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}

/** How far the arrow is pressed in, `s` seconds after a press begins. */
function pressDepth(s: number): number {
  if (s < 0) return 0
  if (s < 0.24) return (s / 0.24) ** 3 // falls, speeding up
  const u = s - 0.24
  return u > 1 ? 0 : Math.exp(-7 * u) * Math.cos(10 * u) // springs back
}

function makeGlyph(material: Material) {
  const root = new Group()
  const arrow = new Group()
  for (const [from, to] of ARROW) arrow.add(tube(from, to, material))
  const tray = tube(TRAY[0], TRAY[1], material)
  root.add(arrow, tray)
  return { root, arrow, tray, trayY: tray.position.y }
}

/** A rounded bar from one point to another, like a stroked line. */
function tube(from: Point, to: Point, material: Material): Mesh {
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const mesh = new Mesh(new CapsuleGeometry(STROKE, Math.hypot(dx, dy), 10, 28), material)
  mesh.position.set((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, 0)
  mesh.rotation.z = Math.atan2(-dx, dy) // capsules lie along y
  return mesh
}

function roundedSquare(size: number, radius: number): Shape {
  const h = size / 2
  const shape = new Shape()
  shape.moveTo(-h + radius, -h)
  shape.lineTo(h - radius, -h)
  shape.absarc(h - radius, -h + radius, radius, -Math.PI / 2, 0, false)
  shape.lineTo(h, h - radius)
  shape.absarc(h - radius, h - radius, radius, 0, Math.PI / 2, false)
  shape.lineTo(-h + radius, h)
  shape.absarc(-h + radius, h - radius, radius, Math.PI / 2, Math.PI, false)
  shape.lineTo(-h, -h + radius)
  shape.absarc(-h + radius, -h + radius, radius, Math.PI, Math.PI * 1.5, false)
  return shape
}

/** A soft round spot, for the shadow (or glow) under the tile. */
function softDisc(): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const context = canvas.getContext('2d')!
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(0.45, 'rgba(255,255,255,0.4)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  context.fillStyle = gradient
  context.fillRect(0, 0, 128, 128)
  return new CanvasTexture(canvas)
}

const clamp = (value: number) => Math.min(1, Math.max(-1, value))
