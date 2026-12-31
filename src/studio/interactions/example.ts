import { utf8 } from './archive'
import { included, json, pack, type Artwork, type Group, type Slot } from './kit'
import { diagram, exampleImage } from './paint'

// Encloses the face and cheeks of all three 128 px poses, not the leaf.
export const sampleHead = { x: .17, y: .15, width: .66, height: .56 }
const credit = { name: '芽芽', author: 'AI Fairy', license: 'CC0' }

async function asset(key: string) {
  const sheet = key === 'land-soft'
  const file = new File([await exampleImage(key)], key + '.png', { type: 'image/png' })
  return { file, width: sheet ? 896 : 128, height: sheet ? 256 : 128 }
}

export function guide(slot: Slot) {
  const frames = slot.frames > 1 ? slot.frames + ' 帧，' + slot.fps + ' 帧/秒' : '1 张静图'
  return slot.guide + '。建议 ' + frames + '，对齐' + slot.anchor + '。'
}

export async function starter(selection: Group[], sample: boolean) {
  const art: Artwork = { 'core:idle': { picture: await asset('idle') } }
  if (sample) {
    art['core:idle']!.hotspots = [{ id: 'leaf', action: 'core:idle', x: .35, y: .05, width: .30, height: .17,
      priority: 5, shape: 'ellipse', base: 'head', accepts: ['touch', 'grip'] }]
    const picture = await asset('land-soft')
    for (const side of ['left', 'right']) {
      art['interaction:edge-peek-' + side] = { picture: await asset('edge-peek-' + side) }
    }
    for (const [key, first, last] of [['land-soft', 0, 5], ['land-hard', 6, 13]] as const) {
      art['interaction:' + key] = {
        picture, grid: { columns: 7, rows: 2, fps: 20, first, last, mark: { id: 'ground', frame: first, x: .5, y: .9 } },
      }
    }
  }
  const modules: Group[] = sample ? ['edge', 'flight'] : selection
  const files = await pack(credit, modules, art, async item => new Uint8Array(await item.picture.file.arrayBuffer()), sample ? sampleHead : undefined)
  files.set('guide/rebound.png', await exampleImage('rebound'))
  const list = included(modules)
  const lines = [
    sample ? '# 芽芽 · 探头与落地示例' : '# 从待机图开始制作精灵',
    '',
    '解压后，在「本地形象」选择 manifest.json 即可试装。只有 art 目录内的图片参与播放。示意图与绘制参数供创作时参考。',
    '建议每格 256 × 256 像素，四周约留 8% 透明边距。左、右分别指所在屏边或行走方向。默认不镜像，文字和不对称饰物应分别绘制。',
    '在精灵工作台「动作库 → 按互动设计角色 → 新建与导出」选择画好的 PNG 或 WebP。按下方文件名可批量建议，逐项确认后再导出。缺少可选动作仍可使用。',
    '精灵图逐行从左往右编号，从 0 开始，包含末帧。静图没有精确接点。红线和方框只提示接点、边线或脸部安全区，不用画进成品。',
    '只有待机图必需。局部热区为可选项，坐标相对于每格左上角，范围 0–1。道具签收另需有效的剧情接收时段及默认分支。蓝色头部安全区独立校准。',
    '复用示例见 guide/rebound.png（三张 128 × 128 姿势）。选择落地动作，设为 3 列 1 行、0–2 帧、每秒 20 帧，输入 0×2 1×2 2×3。导出得到 7 帧、350 毫秒，末帧脚底接点 foot 设为第 6 帧 (0.5, 1)。',
    '台词可选，按阶段和热区绑定本地短句。录音可选，缺音时先用文字验收，静音时不播放。二维分层可另备透明部件、父级、支点、角度限幅和抓点对照表。',
    ...(sample ? ['头部安全区基于整帧，左上角为 (0.17, 0.15)，宽 0.66、高 0.56。换图后请重新校准。', '轻落和重落共用 art/land-soft.png。设为 7 列 2 行，每秒 20 帧。轻落用 0–5 帧，重落用 6–13 帧。两个 ground 接点分别在原图第 0 和第 6 帧。'] : []),
    '',
  ]
  const drawings = await Promise.all(list.map(diagram))
  for (const [i, slot] of list.entries()) {
    const path = 'guide/' + slot.key + '.png'
    files.set(path, drawings[i]!)
    lines.push('## ' + slot.name + ' · ' + slot.key + '.png', '', '![' + slot.name + '](' + path + ')', '',
      slot.enter + ' → ' + slot.exit + '。' + guide(slot),
      '播放方式 ' + ({ once: '单次', loop: '循环', hold: '保持末帧' })[slot.mode] +
        (slot.fallback ? '。缺图时依序尝试 ' + (slot.base ? slot.base + '、' : '') + slot.fallback + ' 和待机。' : '。必需。'), '')
  }
  files.set('README.md', utf8(lines.join('\n')))
  files.set('guide/checklist.json', json(list.map(row => ({ ...row, required: row.id === 'core:idle',
    cell: [256, 256], direction: row.side ?? 'front', optional: ['hotspots', 'lines', 'audio', 'layers'],
  }))))
  return files
}
