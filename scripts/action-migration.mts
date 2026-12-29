import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

type Beat = [at: number, action: string, line?: string]
type Feedback = { pose: string; action: string; message: string; ms?: number; toy?: boolean }
interface Baseline {
  revision: string
  names: Record<string, string>
  poses: string[]
  defaults: Record<string, string>
  related: Record<string, string[]>
  shortcuts: Record<string, [name: string, feedback: Feedback]>
  defaultShortcuts: string[]
  maxShortcuts: number
  events: Record<string, string>
  social: Record<string, [duration: number, roles: [Beat[], Beat[]]]>
  duet: Record<string, string[]>
  stories: [title: string, left: string, right: string, lead: string, reply: string][]
}
const root = new URL('../', import.meta.url)
const doc = new URL('docs/action-migration.md', root)
export const old: Baseline = JSON.parse(readFileSync(new URL('tests/support/action-baseline.json', root), 'utf8'))

const links = {
  '形象解析': 'src/appearance/packAdapter.ts',
  '内置绘制': 'src/appearance/Fairy.tsx',
  '窗口交互': 'src/pet/FloatingPet.tsx',
  '行为选择': 'src/runtime/presenter.ts',
  '社交时序': 'src/social/useLife.ts',
  '原生路线': 'src-tauri/src/desktop/motion/native.rs',
  '剧目选角': 'src/play/duets.ts',
  '取景校准': 'src/play/DuetStage.tsx',
  '旧包兼容': 'tests/pack-fixtures.test.ts',
  '基础姿态': 'src/appearance/Fairy.test.tsx',
  '菜单': 'src/pet/menu.test.tsx',
  '编组': 'tests/groups.test.tsx',
  '行为触发': 'src/studio/runtime.test.tsx',
  '双窗节拍': 'src/social/scene.test.ts',
  '场次结算': 'src-tauri/src/social/tests.rs',
  '沿途范围': 'src-tauri/src/desktop/motion/path.rs',
  '专属片段': 'src/appearance/duetCatalog.test.ts',
  '双宠剧场': 'src/play/DuetStage.test.tsx',
}
type Link = keyof typeof links
type Row = [key: string, id: string, count: string, entry: string, fallback: string, controller: Link, tests: Link[]]
interface Table { title: string; file: string; current: string; size: number; rows: Row[] }

const sources: Record<string, string> = {
  summon: '召唤', head: '摸头', idle: '空闲时钟', play: '玩耍', land: '落地',
}
const scenes: Record<string, string> = {
  snack: '无专属片段时用玩耍或摸头，保留被发现的结局',
  greet: '减动时短暂聆听', welcome: '减动时短暂聆听', watch: '保留原件的摸头动作，伙伴短暂回应',
  mimic: '忙碌或减动时跳过', rest: '忙碌或减动时跳过',
  paper: '接力后段退出只保留已完成的一棒',
  snuggle: '起步受阻改为问候', threat: '任一方不允许威吓时跳过',
  retreat: '起步受阻改为原地警示', counter: '起步受阻改为原地警示',
  tease: '不熟悉时跳过', chase: '起步受阻改为问候', fly: '起飞受阻改为问候',
  carry: '起飞受阻先复核伴飞，再改为问候',
}
const moving = new Set(['snuggle', 'retreat', 'counter', 'chase', 'fly', 'carry'])
const code = (text: string) => '`' + text + '`'
const tag = (key: string, name: string) => code(key) + ' ' + name
const duet = (key: string) => key.replace(/^duet-/, 'duet:')
export const storyId = (left: string, right: string) => 'story:' + left.slice(5) + '-' + right.slice(5)

function fallback(key: string) {
  const indirect = [...new Set([...(old.related[key] ?? []), 'idle'])].filter(k => k !== key)
  const terminal = '内置 ' + code(old.defaults[key]!)
  return indirect.length ? indirect.map(code).join(' → ') + '。' + terminal : terminal
}

export function inventory(): Table[] {
  const keys = 'src/appearance/actions.ts'
  return [
    { title: '标准动作', file: keys, current: 'src/appearance/builtinActions.json', size: 15,
      rows: Object.entries(old.names).map(([key, name]) => [
        tag(key, name), 'core:' + key, '1', '演示、快捷、规则', fallback(key), '形象解析', ['旧包兼容'],
      ]) },
    { title: '内置姿态', file: keys, current: 'src/appearance/actions.ts', size: 5,
      rows: old.poses.map(key => [
        tag(key, old.names[key]!), 'core:' + key, '1', '内置形象绘制', '本地绘制，替代链在此结束', '内置绘制', ['基础姿态'],
      ]) },
    { title: '快捷玩法', file: 'src/pet/Play.tsx', current: 'src/pet/shortcuts.json', size: 9,
      rows: Object.entries(old.shortcuts).map(([key, [name, body]]) => [
        tag(key, name), 'shortcut:' + key, '1', '右键菜单、演示（可广播）',
        code('core:' + body.action) + ' → 内置 ' + code(body.pose), '窗口交互', ['菜单', '编组'],
      ]) },
    { title: '行为事件', file: 'src/studio/scenes.ts', current: 'src/runtime/opportunity.ts', size: 5,
      rows: Object.entries(old.events).map(([key, action]) => [
        code(key), 'pet.' + key, '1', '行为规则 · ' + sources[key],
        '有回应但未指定动作时用 ' + code('core:' + action), '行为选择', ['行为触发'],
      ]) },
    { title: '社交场景', file: 'src/social/scene.ts', current: 'src/social/library.json', size: 15,
      rows: Object.keys(old.social).map(key => [
        code(key), 'social:' + key, key === 'paper' ? '2 或 3' : '2', '桌面相遇、演示', scenes[key]!,
        moving.has(key) ? '原生路线' : '社交时序', ['双窗节拍', moving.has(key) ? '沿途范围' : '场次结算'],
      ]) },
    { title: '双宠专属键', file: 'src/appearance/duetActions.json', current: 'src/appearance/builtinActions.json', size: 26,
      rows: Object.entries(old.duet).map(([key, names]) => [
        tag(key, names[0]!), duet(key), '1 角', '演示、剧目选角', '缺片段时不可确认为专属动作', '剧目选角', ['专属片段'],
      ]) },
    { title: '双宠剧目', file: 'src/play/duets.ts', current: 'src/play/stories.json', size: 16,
      rows: old.stories.map(([name, left, right], index) => [
        name + '（' + index + '）' + code(left) + '、' + code(right), storyId(left, right), '2', '双宠剧场、演示',
        left === right ? '通用姿态与对白排练' : '可换位时先换位，再用通用姿态与对白排练', '取景校准', ['双宠剧场'],
      ]) },
  ]
}

function table({ title, file, current, rows, size }: Table) {
  assert.equal(rows.length, size, title)
  assert.equal(new Set(rows.map(r => r[0])).size, size, title + '旧键重复')
  assert.equal(new Set(rows.map(r => r[1])).size, size, title + '规范标识重复')
  const url = 'https://github.com/Yui100901/ai-fairy/blob/' + old.revision + '/' + file
  return [
    '## ' + title, '', '共 ' + size + ' 项。旧清单见 [' + file + '](' + url + ')，当前定义见 [' + current + '](../' + current + ')。', '',
    '| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(([legacy, id, count, entry, replacement, control, tests]) => {
      const values = [legacy, code(id), count, entry, replacement, '[' + control + ']', tests.map(t => '[' + t + ']').join('、')]
      assert(values.every(v => v && !/undefined|[|\r\n]/u.test(v)), 'Invalid migration row ' + id)
      return '| ' + values.join(' | ') + ' |'
    }),
  ].join('\n')
}

export function migrationDocument() {
  const groups = inventory()
  return [
    '# 旧动作与新入口对照',
    '以 `feb4731b` 为基线，按七种用途分别计数。相同短键可出现在不同层级。例如 `sleep` 既是标准动作和内置姿态，也是一个独立的快捷玩法。行为事件 `pet.*` 是触发条件，不能直接当作动作播放。',
    groups.map(({ title, size }) => '[' + title + ' ' + size + '](#' + title + ')').join(' · '),
    '## 如何读表',
    '- 标准动作列出原有的关联片段查找顺序和最终内置姿态。角色包可能先显示静态图、模型静态姿态或海报。是否允许替代仍由当前授权和预检决定。\n' +
    '- 人数按一次执行的角色槽计算。允许广播时，1 至 3 只精灵分别执行同一单宠计划。分身不额外参与社交结算。专属键只负责剧目中的一角。传纸团可以接力，每棒仍由两只完成。\n' +
    '- 演示默认在小屋静音预演，不移动桌面浮窗或写入关系。用户明确选择桌面联动后仍要核对参与者。精确交接缺少标记或接点时停止，改为普通预演须再次确认。\n' +
    '- 偷吃场景在桌面收到被发现的事件后，双方会改用惊讶对白。小屋预演不接收真实事件，默认播放分享零食的结局。\n' +
    '- 桌面移动只在出发前因路线受阻时尝试表中的替代。撤权、拖动、换装或起飞后失去接点均中断，不补演、不奖励。剧目保留取景、换位和手动校准。\n' +
    '- 剧名后的编号从 0 开始，左右两个专属键按原顺序拼成旧收藏键。例如 `host/story-duet-give-duet-open` 对应 `host/story:give-open`。快捷玩法 `host/toy-ball` 对应 `host/shortcut:ball`。这类收藏键由小屋解释，动作库只使用表内的规范标识。',
    ...groups.map(table),
    '## 如何复核',
    '运行 `pnpm exec vitest run tests/action-migration.test.ts` 对照相同输入下的新结果。测试读[基线数据](../tests/support/action-baseline.json)，不启动旧控制器。标准动作的关联顺序和社交时长还分别取自基线的模型解析器和社交测试。',
    '运行 `pnpm check:actions` 检查本文和当前目录。命令验证规范标识、入口、替代、角色槽位、分段和节拍。快捷玩法及剧目既能读取迁移前的字面量清单，也能读取迁移后的 JSON 目录。`pnpm check` 会在前端测试前运行该命令。',
    '运行 `node scripts/action-migration-check.mjs --write` 重新生成本文。含原始提交的完整仓库可运行 `node scripts/read-action-baseline.mts` 逐项核对归档。仅在重建测试数据时追加 `--write`。浅克隆只需已提交的数据即可测试。',
    '## 回滚演练',
    '参考[野餐点心示例](action-catalog.md#用同一份配置核对小屋和桌面)及[三种档案的原生用例](../src-tauri/src/packs/catalog/shelf/patch/tests/picnic.rs)，分别准备干净档案和已有 v1、v2 测试档案。每轮只用 1 至 3 只精灵。记录候选提交、通过数、检查链接、跳过项和原因，手动 macOS 打包单列。',
    '1. 导入自制角色包。比对原目录摘要，确认旧素材和旧键可读。记录实例位置、服务授权和伙伴关系。\n' +
    '2. 绑定单宠动作和双宠组合，发布前检查依赖。记录来源、动作 ID、修订号、绑定、角色和替代原因，保留上一份已验证的快照。\n' +
    '3. 在小屋静音预演，然后仅为指定实例启用规则。触发同一事件，确认只抽取一次并只结算一次。停用后重启，核对规则保持关闭。\n' +
    '4. 下架一个可移除的依赖，核对诊断中的来源和动作 ID。在「已下架的动作库」中恢复原来源的兼容版本，用原引用重新预演。同名副本可能有不同的来源编号。\n' +
    '5. 在「历史版本」选择上一份已验证的快照并确认切换，按相同条件检索并预演。确认旧引用仍可用，实例位置、服务授权和伙伴关系没有重置。\n' +
    '6. 演出中换装、切走窗口或让第三只退出。逐项检查窗口、道具、延迟语音与状态锁是否释放。',
    '自动核对覆盖清单、角色、动作节拍和替代条件。真实屏幕、声音和资源恢复记录见 [Windows 验收工单](https://github.com/Yui100901/ai-fairy/issues/124)。',
    Object.entries(links).map(([key, file]) => '[' + key + ']: ../' + file).join('\n'),
  ].join('\n\n') + '\n'
}

export function verifyMigration(legacyFiles = new Set<string>()) {
  assert.equal(readFileSync(doc, 'utf8').replaceAll('\r\n', '\n'), migrationDocument(), 'Run node scripts/action-migration-check.mjs --write')
  for (const file of [...Object.values(links), ...inventory().map(table => table.current)]) {
    assert(legacyFiles.has(file) || existsSync(new URL(file, root)), file)
  }
}
