import type { Builtin } from '../preview/model'
import type { Pose, Gaze, Action } from './actions'

export interface FairyProps {
  appearance: Builtin
  pose: Pose
  size: number
  gaze?: Gaze
  activity?: Action
}

type Paint = string | CanvasGradient
type Segment = [number, number] | [number, number, number, number] |
  [number, number, number, number, number, number]

/** A deterministic, transparent frame. Coordinates in the illustration use a 240-unit square. */
export function drawFairy(
  ctx: CanvasRenderingContext2D,
  { appearance, pose, size, gaze, activity }: FairyProps,
  elapsedSeconds = 0,
) {
  const dragon = appearance === 'codex'
  const happy = pose === 'happy'
  const sleeping = pose === 'sleep'
  const listening = pose === 'listening'
  const tired = pose === 'tired'
  const t = elapsedSeconds
  const phase = dragon ? 0 : 1.8
  const breath = Math.sin((sleeping ? 1.8 : 2.7) * t + phase)
  const sway = Math.sin(t * 2 + phase)
  const hop = happy ? Math.max(0, Math.cos(t * 7)) ** 2 * 9 : 0
  const blinkTime = (t + phase) % 4.9
  const blink = Math.max(0, 1 - Math.abs(blinkTime - 3.6) / 0.135)
  const ink = dragon ? '#234958' : '#313466'
  const rim = dragon ? '#67b9b7' : '#7773cb'
  const light = dragon ? '#eafffa' : '#babdff'
  const shade = dragon ? '#a6e1db' : '#8076d8'
  const gold = '#ffcb57'
  const sides = [-1, 1] as const

  function gradient(y1: number, y2: number, ...colors: string[]) {
    const g = ctx.createLinearGradient(0, y1, 0, y2)
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color))
    return g
  }

  function paint(fill: Paint | null, stroke: string | null, width: number) {
    if (fill) {
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke()
    }
  }

  // Each segment is one line, quadratic or cubic curve, in drawing order.
  function path(fill: Paint | null, stroke: string | null, width: number,
    x: number, y: number, ...segments: Segment[]) {
    ctx.beginPath()
    ctx.moveTo(x, y)
    for (const segment of segments) {
      if (segment.length === 2) ctx.lineTo(...segment)
      else if (segment.length === 4) ctx.quadraticCurveTo(...segment)
      else ctx.bezierCurveTo(...segment)
    }
    paint(fill, stroke, width)
  }

  function line(color: string, width: number, x: number, y: number, ...segments: Segment[]) {
    path(null, color, width, x, y, ...segments)
  }

  function oval(x: number, y: number, rx: number, ry: number,
    fill: Paint, stroke: string | null = null, width = 3.5, angle = 0) {
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2)
    paint(fill, stroke, width)
  }

  function sparkle(x: number, y: number, radius: number, color: string) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(radius, radius)
    path(color, null, 0, 0, -1, [0.14, -0.12, 0.78, 0], [0.14, 0.12, 0, 1],
      [-0.14, 0.12, -0.78, 0], [-0.14, -0.12, 0, -1])
    ctx.restore()
  }

  function star(x: number, y: number, radius: number, angle: number) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle)
    ctx.beginPath()
    for (let i = 0; i < 10; i++) {
      const r = radius * (i % 2 === 0 ? 1 : 0.57)
      ctx.lineTo(Math.sin(i * Math.PI / 5) * r, -Math.cos(i * Math.PI / 5) * r)
    }
    const outline = Math.max(1.8, radius * 0.22)
    paint(gradient(-radius, radius, '#fff89a', '#ffb935'), ink, outline)
    oval(-radius * 0.18, -radius * 0.2, radius * 0.14, radius * 0.1, '#fffde9')
    ctx.restore()
  }

  function tail() {
    ctx.save()
    ctx.translate(dragon ? 74 : 160, 200)
    ctx.rotate((sleeping ? 0.04 : 0.13) * sway)
    if (dragon) {
      path(gradient(-38, 13, '#fbfffa', '#a9ebe0'), ink, 4, 9, -13,
        [-40, -3, -45, -20, -50, -41], [-67, -12, -47, 26, 7, 14])
      path('#37cbb0', ink, 3.5, -51, -26, [-59, -31, -70, -44, -62, -61],
        [-54, -53, -47, -51], [-44, -57, -40, -59], [-32, -39, -48, -30, -51, -26])
      line('#a2ffe7', 3, -57, -50, [-59, -46, -56, -41])
      line(rim, 3, -44, 2, [-43, -3, -38, -6])
      line(rim, 3, -30, 10, [-29, 5, -25, 2])
    } else {
      const curl: Segment[] = [[48, 6, 72, -34, 56, -52], [47, -62, 33, -57, 34, -45]]
      line(ink, 32, -4, 4, ...curl)
      line('#7979df', 24, -4, 4, ...curl)
      line('#acafff', 7, 31, -12, [45, -18, 50, -28, 50, -35])
      line('#5657b8', 8, 36, -3, [41, -10, 34, -18, 30, -21])
      line('#5657b8', 8, 51, -19, [50, -26, 41, -29, 37, -29])
      line('#c6caff', 24, 54, -54, [45, -62, 33, -56, 34, -45])
      star(37, -47, 12, -0.3)
    }
    ctx.restore()
  }

  function wing(side: number) {
    ctx.save()
    ctx.translate(120 + 44 * side, 162)
    ctx.scale(side, 1)
    ctx.rotate(sleeping ? 0.55 : 0.13 * Math.sin(t * (happy ? 10 : 3)))
    path(gradient(-37, 21, '#a1ede0', '#3dbdae'), ink, 3.5, -6, -8,
      [17, -41, 54, -40, 60, -34], [47, -24, 48, -11, 52, -5],
      [39, -7, 30, 0, 31, 14], [18, 8, 11, 11, 6, 21], [-6, -8])
    line('#237d82', 2.2, 3, -1, [18, -16, 45, -9])
    line('#237d82', 2.2, 4, 0, [21, -5, 28, 10])
    line('#ecfffa', 3, 13, -19, [35, -36, 49, -33])
    ctx.restore()
  }

  function body() {
    if (dragon) for (const side of sides) wing(side)
    tail()
    const fur = gradient(152, 217, shade, light, shade)
    path(fur, ink, 4, 84, 134, [71, 149, 56, 196, 80, 211],
      [98, 224, 143, 224, 160, 211], [184, 196, 169, 149, 156, 134])
    oval(120, 186, 32, 29, gradient(166, 214, '#fff', dragon ? '#fff5d7' : '#ffeff8'))
    if (dragon) {
      line('#f2dcb1', 2, 97, 192, [120, 201, 143, 192])
      line('#f2dcb1', 2, 101, 204, [120, 212, 139, 204])
    }
    for (const side of sides) {
      ctx.save()
      ctx.translate(120, 0)
      ctx.scale(side, 1)
      oval(36, 209, 19, 16, gradient(199, 224, '#fff', light), ink, 3.7, 0.38)
      oval(38, 213, 7, 4.8, '#ffabb6', null, 0, 0.35)
      oval(33, 204, 2.4, 2.8, '#ffabb6')
      oval(40, 204, 2.4, 2.8, '#ffabb6')
      oval(46, 208, 2.4, 2.8, '#ffabb6')
      ctx.restore()
    }
    path(dragon ? '#17baa5' : '#6050ab', ink, 3, 75, 139,
      [103, 152, 136, 154, 165, 139], [159, 159], [127, 171, 106, 169, 81, 159])
    if (dragon) {
      oval(120, 168, 9.5, 10, gradient(158, 177, '#fff69b', '#ffb637'), ink, 3)
      line('#c5742f', 2.1, 118, 172, [122, 172])
      oval(117, 165, 2.4, 2, '#fff')
    } else {
      star(120, 168, 12, 0.1)
    }
    for (const side of sides) {
      ctx.save()
      ctx.translate(120 + 40 * side, 169)
      ctx.scale(side, 1)
      if (!happy || side !== (dragon ? 1 : -1)) {
        ctx.rotate(listening ? 2.05 : sleeping ? 1.26 : 0.67 + breath * 0.09)
        path(fur, ink, 3.3, -13, -3, [-15, 10, -11, 34, 2, 32],
          [15, 30, 14, 8, 11, -2], [5, -10, -7, -10, -13, -3])
        oval(1, 21, 10.2, 9.4, '#fff')
        line(rim, 1.7, -3, 25, [-3, 29])
        line(rim, 1.7, 3, 25, [3, 29])
      }
      ctx.restore()
    }
  }

  // The waving paw passes in front of the cheek, even at the top of the bounce.
  function wave() {
    const side = dragon ? 1 : -1
    ctx.save()
    ctx.translate(120 + 40 * side, 169)
    ctx.scale(side, 1)
    ctx.rotate(-2.22 + 0.27 * Math.sin(t * 14))
    oval(0, 16, 12.5, 26, light, ink, 3.4)
    oval(0, 40, 15, 15, '#fff', ink, 3.5)
    oval(0, 36, 6, 5, '#ff9fae')
    for (const x of [-8, 0, 8]) oval(x, x ? 43 : 47, 2.5, 2.7, '#ff9fae')
    ctx.restore()
  }

  function ears(side: number) {
    const flick = Math.max(0, Math.sin(2.25 * t + phase + side)) ** 20
    ctx.save()
    ctx.translate(120, 0)
    ctx.scale(side, 1)
    if (dragon) {
      path(gradient(15, 67, '#fff89b', '#ffc867', '#ef9561'), ink, 4, 28, 49,
        [39, 39, 46, 28, 49, 16], [51, 10, 56, 14, 58, 20],
        [65, 41, 59, 56, 46, 68])
      line('#e9954e', 2.5, 47, 28, [51, 33, 59, 33])
      line('#e9954e', 2.5, 40, 40, [49, 47, 58, 46])
      line('#fff9ca', 3.2, 54, 19, [56, 23, 56, 27])
      ctx.translate(56, 88)
      ctx.rotate(0.1 * sway - 0.19 * flick)
      path(gradient(-43, 17, '#fbfffb', '#aceee5'), ink, 3.7, -5, -19,
        [15, -39, 31, -29, 49, -44], [49, -20, 46, -17, 36, -9],
        [43, -10, 48, -11], [45, 3, 28, 19, 4, 17])
      path('#48cebd', null, 0, 9, -14, [22, -25, 31, -19, 41, -31],
        [38, -12, 24, 0, 11, 1])
    } else {
      ctx.translate(52, 66)
      ctx.rotate((sleeping ? 0.18 : 0.04 * sway) - 0.14 * flick)
      path(gradient(-45, 30, '#6961ce', '#adbaff'), ink, 4, -31, -8,
        [-24, -25, 11, -51, 22, -49], [31, -48, 37, -11, 23, 24])
      path(gradient(-40, 4, '#feaed9', '#ffe3ed'), '#6058b4', 2.7, -17, -6,
        [-7, -20, 12, -36, 18, -36], [23, -31, 23, -11, 18, 15])
      path('#fff5fd', null, 0, -16, -2, [-3, -15, 4, -16], [3, -10],
        [10, -14, 14, -15], [9, -6, 13, 3], [20, 0], [14, 16], [-11, 8])
    }
    ctx.restore()
  }

  function eye(side: number) {
    const x = 120 + side * 35
    const y = 104
    const dark = dragon ? '#123746' : '#28254b'
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(side, 1)
    if (happy || sleeping || blink > 0.8) {
      line(dark, 4.5, -12, 1, [0, happy ? -16 : 13, 12, -1])
      if (!happy) line(dark, 2.6, 9, 2, [15, 4])
    } else {
      const lid = (tired ? 0.53 : 1) * (1 - blink)
      ctx.translate(0, (1 - lid) * 5)
      ctx.scale(1, lid)
      const iris = dragon
        ? gradient(-14, 18, '#122e42', '#176d81', '#33e0c8')
        : gradient(-14, 18, '#282250', '#67428a', '#ffb768')
      oval(0, 0, 14.6, 17.8, iris, dark, 2.9)
      const horizontal = gaze ? 4.5 * gaze.x : (dragon ? 1 : -1) * 1.4 + 1.45 * Math.sin(t * 1.35 + phase)
      const vertical = gaze ? 4 * gaze.y - 1.5 : -3.5
      oval(horizontal * side, vertical, 9.4, 11.5, dark)
      line(dark, 4.4, -12, -10, [-5, -22, 10, -23, 15, -8])
      if (!dragon) line(dark, 3.2, 12, -12, [16, -12, 18, -16])
      line(dragon ? '#9bffe5' : '#ffe9a5', 2.3, -7, 11, [-1, 16, 6, 11])
      oval(-4.6 * side, -9, 5.3, 5.5, '#fff')
      oval(5 * side, -3.6, 2.1, 2.2, '#fff')
      sparkle(5.6 * side, 6, 3.9 + breath * 0.6, '#fff')
    }
    ctx.restore()
    ctx.save()
    ctx.translate(x + side * 13, y + 18)
    ctx.rotate(-side * 0.12)
    const pink = ctx.createRadialGradient(0, 0, 2, 0, 0, 15)
    pink.addColorStop(0, '#ff8f9dc9')
    pink.addColorStop(1, '#ff9fa300')
    oval(0, 0, 16, 8, pink)
    line('#f5758a', 1.9, -4, -1, [-6, 2])
    line('#f5758a', 1.9, 2, -1, [0, 2])
    ctx.restore()
  }

  function muzzle() {
    const dark = dragon ? '#364458' : '#44335a'
    if (dragon) {
      oval(114, 111, 1.5, 2.3, ink, null, 0, -0.45)
      oval(126, 111, 1.5, 2.3, ink, null, 0, 0.45)
    } else {
      path('#f583a5', dark, 1.9, 115, 112, [115, 109, 125, 109, 125, 112],
        [125, 114, 121, 117, 120, 117], [119, 117, 115, 114, 115, 112])
    }
    if (happy || tired) {
      const w = happy ? 14 : 7
      const h = happy ? 18 : 12 + 3 * breath
      path('#8a4058', dark, 3, 120 - w, 121, [120, 124, 120 + w, 121],
        [120 + w, 121 + h * 1.3, 120 - w, 121 + h * 1.3, 120 - w, 121])
      oval(120, 121 + h * 0.69, w * 0.55, h * 0.18, '#ff9aa2')
    } else if (listening) {
      oval(120, 126, 4.2, 5.2, '#a55865', dark, 2.4)
    } else if (sleeping) {
      line(dark, 2.6, 115, 124, [120, 128, 125, 124])
    } else if (dragon) {
      path('#fff', dark, 2, 122, 126, [127, 137, 130, 124])
      line(dark, 3, 107, 121, [119, 131, 133, 121])
    } else {
      line(dark, 2.9, 108, 121, [114, 130, 120, 119], [126, 130, 132, 121])
    }
  }

  function headset() {
    line(ink, 11, 39, 93, [39, 12, 201, 12, 201, 93])
    line('#fff7e7', 5, 39, 93, [39, 12, 201, 12, 201, 93])
    for (const side of sides) {
      ctx.save()
      ctx.translate(120 + 80 * side, 104)
      ctx.rotate(0.11 * side)
      oval(0, 0, 13.2, 23, ink, ink, 3)
      oval(3 * side, 0, 10, 19, gold, '#fffbdd', 2.5)
      for (const i of [-1, 0, 1]) {
        const a = 5 + 2 * Math.sin(11 * t + i * 2)
        const x = i * 4.5 + 3 * side
        line(ink, 2.5, x, -a, [x, a])
      }
      ctx.restore()
    }
  }

  function head() {
    ctx.save()
    ctx.translate(120, 139 + (sleeping ? 15 : tired ? 6 : 0) + breath * 2)
    ctx.rotate((sleeping ? -0.14 : listening ? 0.105 : tired ? 0.07 : 0) +
      (happy ? 0.095 : 0.034) * sway)
    ctx.translate(-120, -139)
    for (const side of sides) ears(side)
    const fur = gradient(40, 154, light, dragon ? '#ffffff' : '#b4c6ff', shade)
    path(fur, ink, 4.2, 120, 44,
      [77, 42, 53, 57, 45, 90], [42, 101, 32, 109, 36, 120],
      [41, 145, 83, 155, 120, 155], [159, 155, 199, 144, 204, 120],
      [208, 108, 198, 101, 195, 90], [187, 57, 164, 42, 120, 44])
    if (dragon) {
      path(gradient(34, 67, '#80e8d7', '#faffff'), null, 0, 90, 51,
        [103, 42, 96, 32, 90, 30], [106, 28, 117, 34, 120, 41],
        [120, 34, 131, 29, 143, 32], [135, 37, 129, 42, 137, 52],
        [132, 69, 103, 69, 90, 51])
      line(ink, 3.6, 90, 48, [102, 44, 97, 35, 90, 30], [106, 28, 117, 34, 120, 41],
        [120, 34, 131, 29, 143, 32], [135, 37, 129, 42, 137, 46])
      path('#fffef9', null, 0, 40, 118, [58, 100, 100, 133, 111, 104],
        [114, 98, 126, 98, 129, 104], [140, 133, 182, 100, 200, 118],
        [193, 159, 49, 161, 40, 118])
      path('#50cbb4', null, 0, 120, 61, [127, 69], [120, 79], [113, 69])
      for (const side of sides) oval(120 + 13 * side, 66, 2.4, 4, '#82ddcb', null, 0, side * 0.4)
    } else {
      path('#fff8f5', null, 0, 41, 116,
        [63, 103, 80, 132, 101, 110], [111, 94, 114, 86, 120, 84],
        [126, 86, 129, 94, 139, 110], [159, 132, 177, 103, 199, 116],
        [198, 160, 43, 160, 41, 116])
      path('#7e78d9', null, 0, 108, 46, [111, 67, 120, 72], [129, 67, 132, 46])
      for (const side of sides) {
        oval(120 + side * 22, 55, 4.2, 10.2, '#8b85e2', null, 0, side * 0.28)
        line(ink, 2.7, 120 + 64 * side, 119, [120 + 91 * side, 114])
        line(ink, 2.7, 120 + 63 * side, 125, [120 + 87 * side, 131])
      }
      line('#fff7a4', 4, 184, 56, [172, 64, 159, 66])
      line('#f7b2cf', 4, 188, 63, [176, 72, 167, 73])
      star(175, 61, 14, 0.28 + sway * 0.08)
      sparkle(156, 74, 6, '#fff8ae')
    }
    oval(81, 62, 10, 3.7, '#ffffffa0', null, 0, -0.4)
    oval(69, 69, 3.5, 2.3, '#ffffffa0', null, 0, -0.51)
    if (listening) headset()
    ctx.translate((dragon ? 1 : -1) * 3 + sway * 1.3, 0)
    for (const side of sides) {
      eye(side)
      if (tired || listening) {
        line(ink, 2.6, 120 + side * 30, 81, [120 + side * 37, 79, 120 + side * 41, 84])
      }
    }
    muzzle()
    ctx.restore()
  }

  function accents() {
    if (sleeping) {
      for (let i = 0; i < 2; i++) {
        const rise = (t * 0.42 + 0.45 * i) % 1
        ctx.save()
        ctx.translate(225 + 5 * rise, 47 - 38 * rise)
        ctx.rotate(-0.17)
        ctx.globalAlpha = Math.sin(Math.PI * rise)
        line(ink, 6, -6, -7, [6, -7], [-6, 7], [6, 7])
        line('#fff', 2.6, -6, -7, [6, -7], [-6, 7], [6, 7])
        ctx.restore()
      }
    } else if (tired) {
      ctx.save()
      ctx.translate(55, 90 + breath * 4)
      path('#76dafa', '#466994', 2.7, 0, -14, [-25, 12, 25, 12, 0, -14])
      oval(-3, -2, 1.7, 2.8, '#fff')
      ctx.restore()
    } else {
      sparkle(dragon ? 13 : 24, (dragon ? 17 : 64) + sway * 4,
        9 + 3 * breath, dragon ? '#ffbd47' : '#aba4ff')
      sparkle(231, (dragon ? 108 : 85) - sway * 3, 11 - 2 * breath, gold)
      sparkle(224, (dragon ? 97 : 75) - sway * 3, 4, dragon ? '#71d6c1' : '#aaa4ff')
      if (happy) {
        ctx.save()
        ctx.translate(dragon ? 215 : 23, 23 + 5 * sway)
        ctx.rotate(dragon ? 0.24 : -0.24)
        path('#ff869d', '#bd4f70', 2.2, 0, 11, [-26, -4, -9, -19, 0, -7],
          [9, -19, 26, -4, 0, 11])
        oval(-7, -6, 2.5, 1.8, '#fff1ea', null, 0, -0.4)
        ctx.restore()
      }
    }
  }

  ctx.save()
  ctx.clearRect(0, 0, size, size)
  // Allow the tips of ears and horns to move past their idle bounds.
  ctx.scale(size / 254, size / 254)
  ctx.translate(7, 8)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  oval(120, 221, 69 - hop, 8, '#22345724')
  ctx.save()
  ctx.translate(0, -hop)
  if (appearance === 'dsh') {
    // Whale calf. The flukes and spout move independently of its body.
    const blue = '#245279'
    ctx.translate(0, (sleeping ? 1.2 : 4) * breath)
    ctx.save()
    ctx.translate(175, 143)
    ctx.rotate(.17 * sway)
    path('#6daef3', blue, 4, -12, 5, [13, -12, 8, -39, 7, -49],
      [25, -49, 31, -37, 32, -27], [42, -40, 57, -37, 60, -35],
      [56, -11, 38, -14, 33, -6], [26, 16, 16, 32, -7, 36])
    ctx.restore()
    path(gradient(51, 200, '#9ae5ff', '#5a92e8'), blue, 4, 22, 134,
      [18, 29, 154, 28, 183, 114], [193, 142, 189, 171, 162, 190],
      [115, 225, 19, 211, 22, 134])
    path('#f1fcff', blue, 3.3, 24, 151, [61, 162, 102, 132, 151, 156],
      [167, 166, 174, 169, 186, 156], [185, 215, 35, 237, 24, 151])
    ctx.save()
    ctx.translate(148, 149)
    ctx.rotate((happy || listening ? .65 : .1) * sway)
    path('#78baff', blue, 3.5, 0, 0, [45, -10, 44, 44, 27, 39], [10, 34, 1, 11, 0, 0])
    ctx.restore()
    for (const x of [59, 129]) {
      oval(x - 2, 143, 12, 5, '#ffadba')
      if (sleeping || tired || blink > .5) line(blue, 4, x - 7, 125, [x, 130, x + 7, 125])
      else {
        const dx = (gaze?.x ?? 0) * 3
        const dy = (gaze?.y ?? 0) * 2.5
        oval(x + dx, 123 + dy, 7, listening ? 13 : 10, '#1a3c61')
        oval(x - 2 + dx, 119 + dy, 2.7, 3, '#fff')
      }
    }
    line(blue, 3.5, 86, 135, [95, happy ? 151 : 145, 104, 135])
    oval(67, 83, 16, 6, '#f9ffffb5', null, 0, -.55)
    if (!sleeping) {
      for (const side of sides) {
        const top = (listening ? 7 : 15) + breath * 4 * side
        line('#4a9ed2', 5, 104, 48, [104 + 5 * side, top, 104 + 20 * side, top + 12])
        oval(104 + 29 * side, top + 19, 4, 5, '#6be2ee', blue, 1.8)
      }
    }
  } else {
    body()
    head()
    if (happy) wave()
  }
  ctx.restore()
  accents()
  if (activity === 'thinking') {
    const shift = Math.sin(t * 3) * 3
    oval(168, 55 + shift, 5, 5, '#fff', '#416f91', 2)
    oval(183, 42 + shift, 8, 7, '#fff', '#416f91', 2)
    oval(203, 24 + shift, 26, 15, '#fff', '#416f91', 2)
    for (let i = 0; i < 3; i++) oval(193 + 10 * i, 24 + shift - Math.sin(t * 6 - i) * 2, 2.6, 2.6, '#416f91')
  } else if (activity === 'playing') {
    star(194 + Math.sin(t * 4) * 13, 76 - Math.abs(Math.sin(t * 5)) * 44, 17, t * 3)
  }
  ctx.restore()
}
