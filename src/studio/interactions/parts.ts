export interface Part {
  id: string
  name: string
  base: 'head' | 'body'
  parent?: string
  opposite?: string
}

function pair(key: string, name: string, base: Part['base'], parent?: string): Part[] {
  return (['left', 'right'] as const).map(side => ({
    id: key + '-' + side, name: (side === 'left' ? '左' : '右') + name, base,
    parent: parent ? parent + '-' + side : base, opposite: key + (side === 'left' ? '-right' : '-left'),
  }))
}

// Side is anatomical. Mirroring a pose changes the location, not its identity.
export const standardParts: readonly Part[] = [
  { id: 'head', name: '头部', base: 'head' },
  { id: 'crown', name: '头顶', base: 'head', parent: 'head' },
  ...pair('cheek', '脸颊', 'head'),
  ...pair('ear', '耳', 'head'),
  ...pair('horn', '角', 'head'),
  { id: 'body', name: '躯干', base: 'body' },
  { id: 'chest', name: '胸口', base: 'body', parent: 'body' },
  ...pair('arm', '臂', 'body'),
  ...pair('hand', '手', 'body', 'arm'),
  ...pair('leg', '腿', 'body'),
  ...pair('foot', '脚', 'body', 'leg'),
  ...pair('wing', '翼', 'body'),
  { id: 'tail', name: '尾巴', base: 'body', parent: 'body' },
  { id: 'bag', name: '背包', base: 'body', parent: 'body' },
  { id: 'prop', name: '道具', base: 'body', parent: 'body' },
]

export function partById(id: string, custom: readonly Part[] = []) {
  return standardParts.find(part => part.id === id) ?? custom.find(part => part.id === id)
}
