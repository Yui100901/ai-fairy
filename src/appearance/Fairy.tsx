import { isTauri } from '@tauri-apps/api/core'
import { builtinAdapter } from './builtin'
import type { ModelSettings, PlaybackSettings } from './model3d'
import { packAdapter } from './packAdapter'
import { RenderSurface, type SurfaceProps } from './RenderSurface'

const registry = { builtin: builtinAdapter, pack: packAdapter }

type Display = Pick<SurfaceProps, 'instanceId' | 'ownerRevision' | 'sourceId' | 'localPose' | 'round' | 'demoRoll' | 'demoTime' | 'target' | 'lift' | 'gaze' | 'appearance' | 'pose' | 'size'
  | 'still' | 'action' | 'packId' | 'onNotice' | 'onModelFailure' | 'revision' | 'onPaint' | 'onInvalidate' | 'onPoseEnd'> & (
  | { purpose?: 'preview'; modelSettings?: PlaybackSettings; tossOwner?: string; tossImage?: SurfaceProps['tossImage'] }
  | { purpose: 'desktop' | 'group'; modelSettings?: ModelSettings & { previewClip?: never } }
)

// Preview and desktop callers cannot pin a draft or opt into an audio track.
export function Fairy({ purpose = 'preview', packId, ...display }: Display) {
  return <RenderSurface {...display} registry={registry} purpose={purpose}
    packId={packId && isTauri() ? packId : null} />
}

type Sample = Pick<SurfaceProps, 'plan' | 'track' | 'modelSample' | 'round' | 'instanceId' | 'sourceId' | 'revision' | 'modelSettings' | 'candidate' | 'listen' | 'size' | 'still' | 'onNotice'
  | 'onModelFailure' | 'onPaint' | 'onInvalidate'> & { packId: string; action: string }

// The main-window wardrobe and studio can supply a native preview plan.
// Only an explicit wardrobe audition opts into audio.
// Native commands independently check the window, binding and asset ID.
export function WardrobeFrame({ packId, ...sample }: Sample) {
  return <RenderSurface {...sample} registry={registry} purpose="wardrobe" target="wardrobe"
    packId={isTauri() ? packId : null} appearance="codex" pose="idle" />
}
