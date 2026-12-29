import type { Saved, Template } from './export'

const targets = {
  windows: {
    arch: 'x64', suffix: '.exe', dependency: 'Windows x64 · 需要 WebView2 运行时',
    review: '单个 EXE，未数字签名，系统可能提示未知发布者。',
    share: '复制这一个文件即可。',
  },
  macos: {
    arch: 'arm64', suffix: '.app', dependency: 'macOS 13+ · Apple 芯片 arm64 · 使用系统 WKWebView',
    review: '在本机生成临时签名，不包含开发者身份或公证。其他 Mac 可能阻止打开。',
    share: '保留完整 .app，勿单独复制包内文件。',
  },
  linux: {
    arch: 'x64', suffix: '.AppImage', dependency: 'Linux x64 · Ubuntu 24.04 · 需要 WebKitGTK 4.1 和 GTK 3',
    review: '未签名的 AppImage。直接运行需可执行权限和 FUSE 支持，音视频播放依赖系统解码器。',
    share: '复制完整 AppImage 并允许执行。无法挂载时可加 --appimage-extract-and-run，依赖诊断用 --solo-diagnose。',
  },
}

export function destination(template?: Template) {
  if (!template || !Object.hasOwn(targets, template.system)) return
  const target = targets[template.system as keyof typeof targets]
  if (template.arch === target.arch) return target
}

export function signatureLabel(output: Saved) {
  switch (output.signature) {
    case 'adHoc': return '本机临时签名 · 未公证'
    case 'developer': return '开发者签名 · 未确认公证'
    case 'notarized': return '开发者签名 · 已公证'
    default: return output.signed ? '已签名' : '未签名'
  }
}
