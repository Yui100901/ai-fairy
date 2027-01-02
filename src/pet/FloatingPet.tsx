import { ornaments } from '../calendar/clock'
import { StoryChoice, useStory } from './StoryChoice'
import { useReplyFrame } from './replyFrame'
import { openChannel } from '../runtime/channel'
import { touchTrace } from '../runtime/touchTrace'
import { PerchControls, usePerchAlignment } from './Perch'
import { hang, perchHint, seat } from '../social/perch'
import { useLife, useMyLife } from '../social/useLife'
import { useFrameMeter } from '../appearance/frameMeter'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { Desktop } from '../desktop'
import { usePetQuota } from '../panels/quota/petQuota'
import { knockQuota, SummaryRows } from '../panels/quota/QuotaStrip'
import { usePublishedPins } from './publishedPins'
import { validReference } from '../runtime/single'
import { useDesktopCue } from '../play/desktopDemo'
import type { Pet } from '../preview/model'
import { appNames, type Visual } from '../profiles/model'
import { useVisual } from '../profiles/useProfiles'
import { actionPose } from '../studio/scenes'
import { napFrame } from './nap'
import { Nest } from './Nest'
import { useGroupActivity } from './groupActivity'
import { useGroupFrames } from './groupFrames'
import { usePetViewport } from './viewport'
import { groupLayout } from './groupLayout'
import { useAttention, type AttentionHost } from './attention'
import { useAffection } from './affection'
import { useCaress } from './caress'
import { beginDrag } from './drag'
import { dragTrace } from './dragTrace'
import { useMemberPlacement } from './memberPlacement'
import { beginGrip, useFlight, type Grip, type ReleaseGrant } from './gravity'
import { useDock, usePeek } from './dock'
import { useEdgeHand, useEdgeStage, usePeekOffset } from './interactionPhase'
import { useInteractionReceipt } from './interactionReceipt'
import { interactionId } from '../appearance/interactions'
import { useLift, liftMessages } from './lift'
import { useTouchPsychology } from './touchPsychology'
import { useTouchMood, moods } from './touchMood'
import { usePropOffers } from './propOffers'
import { locationOf, memberHit, partSignal, sameHit, type MemberHit, type PartSignal } from './gesture'
import { usePartClicks } from './partClicks'
import { NetworkStrip } from './NetworkStrip'
import { publishMask, useHitMap } from './hitMap'
import { useActivity, useWindowMind } from '../psychology/useMind'
import { useWindowLines } from './lines'
import { useWindowReaction } from './reactions'
import { actionName, feedback, Menu, shortcuts, type Activity } from './Play'
import './play.css'

const dragDistance = 6
interface Props { pet: Pet; host?: Desktop; recording?: boolean }
type Status = Awaited<ReturnType<NonNullable<Desktop['status']>>>
type Panel = 'play' | 'desktop'
type Pointer = { candidate?: MemberHit; at?: number; member?: number; pointerId: number; clientX: number; clientY: number;
  pointerType?: string; shiftKey?: boolean; prop?: boolean; drifted?: boolean; captured?: boolean }

// No audio, transcripts or account data cross window boundaries. A crashed
// recorder must never leave this pet permanently locked in listening mode.
function useRecording(id: Pet['id'] | undefined) {
  const [active, setActive] = useState<Pet['id']>()
  useEffect(() => {
    if (!id) return
    let channel: BroadcastChannel
    let timer: number | undefined
    try { channel = openChannel('ai-fairy:recording:v1') }
    catch { return }
    channel.onmessage = ({ data }) => {
      if (data?.id !== id || typeof data.recording !== 'boolean') return
      window.clearTimeout(timer)
      setActive(data.recording ? id : undefined)
      if (data.recording) timer = window.setTimeout(() => setActive(undefined), 65_000)
    }
    return () => {
      window.clearTimeout(timer)
      channel.close()
      setActive(undefined)
    }
  }, [id])
  return !!id && active === id
}

export function FloatingPet({ pet, host, recording: local = false }: Props) {
  useFrameMeter(host ? pet.id : undefined)
  const listening = useRecording(host ? pet.id : undefined)
  const recording = local || listening
  const [status, setStatus] = useState<Status>()
  useEffect(() => {
    let live = true
    const detach = dragTrace && host && dragTrace.attach(host)
    void host?.status?.().then(value => { if (live) setStatus(value) }).catch(() => {})
    return () => { live = false; if (detach) detach() }
  }, [host])
  const { value: current, loading, failed, retry } = useVisual(pet, host?.profiles)
  const value = host?.solo?.visual ?? current
  const scales = [value.scale, ...(value.group?.copies ?? [])].join(',')
  const previousScale = useRef<string | undefined>(undefined)
  const [resizeFailed, setResizeFailed] = useState(false)
  useEffect(() => {
    const previous = previousScale.current
    previousScale.current = scales
    if (previous === undefined || previous === scales || !host?.resize) return
    let live = true
    void host.resize().then(() => { if (live) setResizeFailed(false) })
      .catch(() => { if (live) setResizeFailed(true) })
    return () => { live = false }
  }, [host, scales])

  // A rejected refresh may mean the owner was disabled or removed. Leave no
  // previous player or hit map active while waiting for an authorized read.
  useEffect(() => {
    if (failed && host) void publishMask(host, [], () => {})
  }, [failed, host])
  if (failed) return <main className="fairy-unavailable">
    <span role="alert">无法读取精灵</span>
    <button onClick={() => void retry()}>重试</button>
    {host && <button onClick={() => void host.show(pet.id, false).catch(() => retry())}>收起</button>}
  </main>

  // The preview default is not the native owner's look. Mounting it even
  // briefly would publish the wrong silhouette before the first pack frame.
  if (loading && !host?.solo?.visual) return null

  // Never transfer a captured pointer or pending action to a new owner or look.
  return <PetSurface key={[pet.id, value.appearance, value.packId, recording].join('/')}
    pet={pet} host={host} status={status} visual={value} recording={recording} failed={resizeFailed} />
}

function PetSurface({ pet, host, visual, recording, failed, status }: Props & {
  visual: Visual; failed: boolean; status?: Status
}) {
  const { name, appearance, packId, app, group } = visual
  const displayName = visual.displayId ? name + ' · ' + visual.displayId : name
  const viewport = usePetViewport(host?.watchScale)
  const grid = groupLayout(visual, ...viewport)
  const grouped = grid.members.length > 1
  const placement = useMemberPlacement(host, grouped && status?.mode === 'desktop' && status.canPosition,
    [visual.revision, visual.scale, group?.copies.join(',')].join('/'))
  const { members, width, height } = placement.layout?.members.length === grid.members.length ? placement.layout : grid
  const free = grouped && group?.mode === 'free'
  const [selection, setSelected] = useState(0)
  const selected = members[selection] ? selection : 0
  const anchor = members[selected]!
  const memberName = (index: number) => index ? '副本 ' + index : '原件'
  const [error, setError] = useState(false)
  const [panel, setPanel] = useState<Panel>()
  const menu = panel !== undefined
  const [hidden, setHidden] = useState(document.hidden)
  const [hovered, setHovered] = useState(false)
  const keyboard = useRef(false)
  const interaction = [visual.id, visual.revision, visual.scale, group?.mode, group?.copies.join(',')].join('/')
  const activity = useGroupActivity(members.length, free, interaction)
  const compatible = new URLSearchParams(location.search).get('compat') === '1' ||
    (status !== undefined && status.mode !== 'desktop')
  const hint = !compatible ? '' : status?.mode === 'wayland' ? 'Wayland · 拖动标题栏'
    : status?.mode === 'uncomposited' ? 'X11 · 普通窗口' : '兼容模式 · 普通窗口'
  const root = useRef<HTMLElement>(null)
  const receipt = useInteractionReceipt(root, [pet.id, packId, interaction, hidden].join('/'))
  const origin = useRef<Pointer | null>(null)
  const approved = useRef<MemberHit>(undefined)
  const suppressed = useRef(false)
  const firstClick = useRef<MemberHit | null | undefined>(undefined)
  const dragging = useRef<(() => void) | undefined>(undefined)
  const kind = recording ? 'record' : activity.kind
  const stroking = kind === 'pat' || kind === 'tickle'
  const occupied = hidden || kind === 'drag' || kind === 'record'
  const flight = useFlight(interaction)
  const flying = !!flight.frame
  const {mind,status:mindStatus} = useWindowMind(visual, !!host?.life && !!host.profiles && !host.solo && !hidden)
  const settings = useMyLife(visual, !!host?.life && !hidden)
  const muted = !!(settings?.muted || settings?.prefs.paused || settings && settings.pauseUntil * 1000 > Date.now())
  const lift = useLift(interaction, kind === 'drag', flying || (kind === 'land' && !flight.landing))
  // Incoming work must be able to retire even an active question.
  const companionBusy = useRef(true)
  const live = useWindowReaction(visual, flying || !host || menu || hidden ||
    (!stroking && kind !== 'idle' && kind !== 'chat' && kind !== 'sleep'), companionBusy, host?.quota?.reminders)
  const pins = usePublishedPins(visual, host, menu, !!live || flying || occupied || failed || error, hovered)
  const replyReserved = useRef(false)
  const reply = useReplyFrame(visual, flying || !host || menu || occupied || !!pins.frame || failed || error ||
    (kind !== 'idle' && kind !== 'chat'), replyReserved)
  const story = useStory(host?.story, visual.revision, root,
    !!live || flying || menu || occupied || failed || error || !!pins.frame || !!reply || kind !== 'idle', hovered)
  const question = story.question ?? pins.question
  const custom = story.frame ?? pins.frame ?? reply
  const demo = useDesktopCue(visual, !host || story.active || flying || menu || !!custom || hidden || failed || error || kind !== 'idle')
  const cue = demo.display
  const blockLines = story.active || hidden || !!custom || menu || !!cue || !!live || recording || muted
  const receiving = !!question?.receive && !hidden && !menu && !cue && !live && !recording && !muted
  const inputMap = host && !host.solo ? visual.interactionMap : undefined
  const stage = flight.frame?.phase ? { stage: flight.frame.phase, round: flight.frame.round }
    : lift.pose && !flight.landing && kind !== 'land' ? { stage: lift.pose.phase, round: lift.pose.round } : activity.sleepEvent
  const awake = free && kind === 'sleep' ? activity.plays.map(p => p.kind === 'idle' ? '1' : '0').join('') : undefined
  // A hotspot can be declined by the host. Keep the current caption during
  // that decision, but preserve the ordinary body double-click chat lock.
  const { cue: line, gesture, detail, paint: linePaint, bubble } = useWindowLines(visual, !!host, blockLines || flying || occupied ||
    kind === 'chat' || (kind === 'body' && !activity.latest.hotspot) || kind === 'sleep', stage, blockLines, awake, receiving)
  const dock = useDock(pet.id, host, compatible || placement.start ? undefined : status, hidden, kind === 'drag', [interaction, width, height].join('/'))
  // Only the workbench performs queries. Pinning and hovering change the
  // presentation of the same two authorized, expiring summaries.
  const rows = usePetQuota(visual, !!(host && (!host.solo || host.solo.quota)))
  const pinSummary = !!(rows.length && host?.life && !host.solo && host.grip && host.toss && host.interaction &&
    status?.canPosition && !grouped && !dock.active && !hidden && !failed && !error)
  const life = useLife({ settings, wall: dock.wall, pinSummary, enabled: !!host?.life, root, visual, hidden, flying, compatible, original: members[0]!,
    sleepBlocked: menu || !!live || !!custom || !!failed || !!error || hidden || recording,
    sleepTurn: activity.sleepEvent?.stage === 'sleep-deep' ? activity.sleepEvent.round : undefined,
    holdPerch: !dock.active && !hidden && !failed && !error &&
      (menu || ((!!cue || !!live || !!line) && kind === 'idle') ||
        (!story.active && !custom && !['idle', 'drag', 'escape', 'record'].includes(kind))),
    // A phase caption belongs to the flight. Marking it busy would revoke
    // the same native ticket before the next bounce or landing.
    busy: story.active || dock.active || menu || !!custom || hidden || !!cue || !!live ||
      (!!line && !(flying && line.textOnly && line.interactionId)) || (kind !== 'idle' && kind !== 'escape') || failed || error })
  useLayoutEffect(() => {
    if (!life.gravity && dock.wall) dock.observe({ requestId: dock.wall.requestId, near: null })
    else if (life.wall) dock.observe(life.wall)
  }, [life.gravity, life.wall, dock.wall?.requestId])
  const collapsed = usePeek(host, hidden ? undefined : dock.peek, hovered,
    story.active || menu || !!custom || !!cue || !!line || kind !== 'idle', host?.solo?.quiet ?? life.quiet, live?.level, dock.wall?.near,
    status?.trackDrag ? () => { if (!origin.current && !dragging.current) setHovered(false) } : undefined)
  useActivity(visual,mind,hidden || life.paused || life.quiet || muted,
    activity.sleepEvent?.stage === 'sleep-deep')
  const motionAllowed = !life.paused && !life.reduced && !life.prefs?.fixed
  const mapped = !!packId && !host?.solo && !grouped && motionAllowed
  const onStrip = life.quota === 'seat'
  const [knocking, knock] = useState<'left' | 'right'>()
  const hasStrip = !!life.quota
  useLayoutEffect(() => {
    if (!knocking) return
    if (!hasStrip || kind !== 'idle' || menu || live || custom || cue || line) { knock(undefined); return }
    const timer = window.setTimeout(() => knock(undefined), 650)
    return () => window.clearTimeout(timer)
  }, [knocking, hasStrip, kind, menu, live, custom, cue, line])
  const resting = (onStrip || !!life.support) && !dock.active && !story.active && !custom && !cue && !live && !line && kind === 'idle' && !life.ledge
  const hanging = resting && mapped && (life.tryingHang || life.support?.pose === 'hang')
  const seated = resting && !hanging && (onStrip || (life.support?.pose === 'sit' && life.support.anchor < 1))
  const strideHint = usePerchAlignment(root, resting || life.ledge ? life.baseline : undefined,
    members[0]!.size, seated, life.stride, mapped, hanging ? hang : life.stride ? undefined : life.ledge)
  const edgeSide = mapped && !hidden && !menu && !story.active && !custom && !cue && !line &&
    !live && kind === 'idle' && !failed && !error ? dock.peek : undefined
  const edge = useEdgeStage(edgeSide, !!collapsed)
  usePeekOffset(root, !grouped && motionAllowed && collapsed ? dock.peek : undefined, width, members[0]!, edge && edgeSide)
  useEdgeHand(root, edge && edgeSide, width, members[0]!, interaction)
  const wave = !mapped && motionAllowed && !story.active && !!dock.peek && !collapsed && hovered && !menu && !live && kind === 'idle'
  const plays = activity.plays
  const selectedKind = plays[selected]!.kind
  useLayoutEffect(() => {
    if (live || failed || error || life.paused) activity.cancelNaps()
  }, [live, failed, error, life.paused, activity.cancelNaps])
  function wake(index: number) {
    if (!plays[index]?.nap) return false
    firstClick.current = null
    activity.wake(index)
    setPanel(undefined)
    return true
  }
  const attention = useAttention(life.attention ?? (host as AttentionHost | undefined), members[0]!, {
    owner: pet.id, mind, visual,
    blocked: story.active || flying || dock.active || life.reserved || !!custom || occupied || menu || !!cue || !!live || !!line || kind !== 'idle' || failed || error,
    compatible, grouped, hovered, dragging: kind === 'drag', pressed: origin, revision: interaction,
  })
  const gravity = !!(life.gravity && attention.motion && !grouped && host?.grip && host.releaseGrip && host.toss && host.interaction)
  const canLift = !!(life.prefs?.liftMotion && motionAllowed && attention.motion && !grouped &&
    !host?.solo && !compatible && !hidden && !recording && !failed && !error && !life.quiet)
  useLayoutEffect(() => { if (!canLift) lift.clear() }, [canLift])
  const capture = !!((gravity || life.perch || canLift) && attention.motion && !grouped && host?.grip && host.releaseGrip && host.interaction &&
    !menu && !hidden && !error && !failed && !recording)
  const track = !!(status?.trackDrag && host?.trackDrag && host.interaction && host.confirmDrag)
  const authorized = gravity && capture
  useLayoutEffect(() => {
    if ((flying || flight.landing) && !authorized) flight.stop()
    else if (flight.landing && kind !== 'land' && kind !== 'dizzy') flight.stop()
  }, [authorized, flying, flight.landing, kind, flight.stop])
  const available = !story.active && !flying && !menu && !custom && !hidden && !cue && !live && !line && !failed && !error
  const handFree = available && (!life.reserved || !!life.watch?.playing)
  const offers = usePropOffers(question, pins, !!life.prefs?.propInvites && !compatible && !grouped && !host?.solo &&
    !life.quiet && !life.paused && handFree && kind === 'idle', interaction, story.active || !!pins.frame)
  const affection = useAffection({
    enabled: life.affection && attention.motion, revision: interaction,
    available: available && kind === 'idle' && (!life.reserved || !!life.watch),
    watch: life.watch, temperament: life.prefs?.temperament,
  })
  const psychology = useTouchPsychology(visual,mind,canLift ? lift.pose : undefined,
    !hidden && !recording && !life.quiet && !life.paused && !host?.solo)
  const mood = useTouchMood(interaction + '/' + (mind?.revision ?? 'unavailable'),
    !!life.prefs?.touchMood && !host?.solo && !life.quiet && !life.paused && !hidden,
    blockLines || flying || life.reserved || !!affection.reaction || failed || error ||
      !['idle', 'head', 'body', 'pat', 'tickle'].includes(kind), detail, psychology.touch)
  const scene = life.assisting ? life.scene : flight.frame ?? affection.reaction ?? (life.watch ? undefined : life.scene)
  const message = affection.soothed && (kind === 'pat' || kind === 'head') && plays[0]!.kind === kind
    ? '好啦，不生气啦！' : activity.latest.nap?.stage === 'sleep-call' ? '嗯…听到了。'
      : activity.latest.nap?.stage === 'sleep-rise' ? '起床啦！' : activity.latest.nap?.stage === 'return' ? '' : feedback[kind].message
  const canCaress = attention.caress && handFree && kind === 'idle' && plays[0]!.kind === 'idle'
  const caress = useCaress(canCaress, interaction)
  const partCaress = inputMap?.gestures && Object.values(inputMap.gestures).some(list =>
    list.includes('stroke') || list.includes('tickle'))
  useLayoutEffect(() => {
    if (stroking && (!attention.caress || !handFree)) activity.play('idle', 0)
  }, [stroking, attention.caress, handFree, activity.play])

  useLayoutEffect(() => {
    demo.check(!!live || !!line || !!scene || life.reserved || !!origin.current, life.paused || life.quiet)
    replyReserved.current = story.active || life.reserved || !!line || !!scene || !!origin.current || !!cue
    companionBusy.current = muted || life.quiet || life.paused || !!cue || story.active || life.reserved || !!custom || !!line || !!scene || kind !== 'idle' || !!origin.current || failed || !!error
  })
  const wasSeated = useRef(false)
  const [leavingStrip, leaveStrip] = useState(false)
  const canLeave = mapped && !hidden && !menu && !live && !story.active && !custom && !cue && !line &&
    !scene && !life.reserved && !life.support && !life.ledge && !flying && !dock.active && kind === 'idle'
  useLayoutEffect(() => {
    const lost = wasSeated.current && !onStrip
    wasSeated.current = onStrip && seated && mapped
    if (!lost || !canLeave) { leaveStrip(false); return }
    leaveStrip(true)
    const timer = window.setTimeout(() => leaveStrip(false), 500)
    return () => window.clearTimeout(timer)
  }, [onStrip, seated, mapped, canLeave])
  const toy = custom ?? line
  const frames = members.map(({ size }, index) => {
    if (custom && (!free || custom.member === index)) {
      return { size, pose: actionPose(custom.action), action: custom.action, sourceId: custom.sourceId, round: custom.round, gaze: reply?.gaze }
    }
    // The line still owns its bubble and sound. An ordinary line's generic
    // pose must not displace an acknowledged landing or start a second one.
    if (mapped && authorized && flight.landing && (!line?.sourceId || line.textOnly) && (kind === 'land' || kind === 'dizzy')) {
      return { size, pose: feedback[kind].pose, action: interactionId(flight.landing.phase), sourceId: 'builtin', round: flight.landing.round }
    }
    const sleeper = plays[index]!
    if (sleeper.nap && !live && !recording) {
      return { size, ...napFrame(sleeper.nap, sleeper.turn, mapped, activity.painted) }
    }
    if (life.goodnight && index === 0) {
      return { size, pose: 'idle' as const, action: mapped ? interactionId('goodnight') : 'idle',
        localPose: mapped && life.goodnightSide ? 'goodnight-' + life.goodnightSide : undefined,
        round: life.goodnight, sourceId: mapped ? 'builtin' : undefined }
    }
    if (kind === 'drag' && line?.partReceipt && !line.textOnly && !flying && !life.reduced &&
        (!free || line.member===index)) {
      return { size, pose: actionPose(line.action), action:line.action, sourceId:line.sourceId, round:line.round,
        paint:line.confirm ? linePaint : undefined }
    }
    if (canLift && lift.pose && kind === 'drag') {
      return { size, pose: feedback.drag.pose, action: mapped ? interactionId(lift.pose.phase) : 'dragging',
        round: lift.pose.round, sourceId: mapped ? 'builtin' : undefined, lift: lift.pose }
    }
    // An announced mood can outlive its short animation. Do not replay
    // the touch drawing as the mood restores the ordinary pose.
    if (mapped && sleeper.hotspot && !live && !cue && !recording && !lift.pose && !mood.feedback && !mood.state?.mood &&
        !life.assisting && (!line || line.textOnly) && !flight.frame && !menu && !hidden) {
      const { pose, action } = feedback[sleeper.kind]
      return { size, pose, action, localPose: 'touch:' + sleeper.hotspot, round: sleeper.turn,
        onPoseEnd: () => activity.finishTouch(sleeper.turn) }
    }
    if (line && !flying && (!lift.pose || kind === 'land' && line.sourceId) && !line.textOnly && (!free || line.member === index)) {
      return { size, pose: actionPose(line.action), action: line.action, sourceId: line.sourceId, round: line.round, paint: line.confirm ? linePaint : undefined }
    }
    if (cue?.frame) return { size, pose: actionPose(cue.frame.action), action: cue.frame.action,
      sourceId: cue.frame.sourceId, still: life.reduced || cue.frame.still || cue.frame.paused,
      demoRoll: cue.frame.roll, demoTime: cue.frame.time, round: cue.round, paint: cue.paint }
    if (mapped && !life.assisting && flight.frame?.phase) {
      const bump = flight.frame.phase === 'collision' && flight.frame.flight?.progress?.quota
      return { size, pose: actionPose(flight.frame.action), action: interactionId(flight.frame.phase),
        localPose: bump ? 'bar-bump' : undefined, sourceId: 'builtin', round: flight.frame.round, lift: lift.pose }
    }
    if (mapped && mood.feedback && !index) {
      return { size, pose: feedback.head.pose, action: interactionId(mood.feedback), sourceId: 'builtin', round: mood.state?.round }
    }
    if (mapped && lift.pose?.phase === 'release' && !flight.frame?.phase && !flight.landing) {
      return { size, pose: feedback.drag.pose, action: interactionId('release'), sourceId: 'builtin',
        round: lift.pose.round, lift: lift.pose }
    }
    if (mapped && life.ledge && scene === life.scene) {
      return { size, pose: actionPose('moving'), action: life.ledge, sourceId: 'builtin' }
    }
    if (knocking && hasStrip && !live && !scene) return { size, pose: 'happy' as const, action: 'touched',
      localPose: mapped ? 'bar-tap-' + knocking : undefined }
    if (hanging) return { size, pose: 'idle' as const, action: hang, sourceId: 'builtin' }
    if (seated && mapped) return { size, pose: 'idle' as const, action: seat, sourceId: 'builtin',
      localPose: onStrip ? 'bar-seat' : undefined }
    if (leavingStrip && canLeave) return { size, pose: 'idle' as const, action: 'idle', localPose: 'bar-leave' }
    if (edge) return { size, ...edge, sourceId: 'builtin',
      // Proximity changes before the layout effect advances the action.
      // Avoid restarting the current pose in that intermediate render.
      pose: edge.action.startsWith('interaction:edge-show-') ? 'happy' as const : 'idle' as const,
      // A binding edit can change the held picture without a profile edit.
      round: mind?.catalogRevision ?? edge.round }
    if (scene && (!free || index === 0)) return { size, pose: actionPose(scene.action), action: ('duet' in scene && typeof scene.duet === 'string' && scene.duet) || scene.action }
    if (wave) return { size, pose: 'happy' as const, action: 'duet-wave' }
    const play = plays[index]!
    const { pose, action } = feedback[recording ? 'record' : play.kind]
    // The same clip started independently on two free members is at two
    // different times. Only idle and common window cues can share that clock.
    const timeline = free && !cue && !live && !recording && action !== 'idle' ? play.turn : undefined
    return { size, gaze: action === 'idle' ? attention.gaze : undefined, pose: live?.pose ?? pose,
      action: live?.action ?? action, timeline }
  })
  const [failures, setFailures] = useState(() => new Map<() => void, string>())
  const report = useCallback((retry: () => void, reason: string) => {
    setFailures(previous => {
      const next = new Map(previous)
      if (reason) next.set(retry, reason)
      else next.delete(retry)
      return next
    })
  }, [])
  const images = useGroupFrames(visual, frames, root, report)
  useLayoutEffect(() => {
    // A static fallback may retain the same sleep/idle bitmap across two
    // stages. Reuse that actual paint only after the player has synchronized.
    if (mapped) return
    for (const [i, p] of activity.plays.entries()) {
      if (!p.nap || p.nap.painted) continue
      const canvas = root.current?.querySelector<HTMLCanvasElement>(`[data-member="${i}"] canvas`)
      if (canvas) napFrame(p.nap, p.turn, false, activity.painted).paint(canvas)
      if (!free) break
    }
  }, [mapped, free, activity.plays, activity.painted])
  const modelReason = [...new Set(failures.values())].join(' ')
  const idleHint = modelReason ? [hint, '三维显示失败，右键重试'].filter(Boolean).join(' · ') : hint
  const actions = shortcuts(visual.shortcuts)
  const labels = menu && actions.length > 1 ? actions.map(id => validReference(id) ? pins.items.get(id)?.name : undefined) : []
  const theme = labels[0]?.split(' · ')[0]
  const prefix = theme && labels.every(s => s?.startsWith(theme + ' · ') && s.slice(theme.length + 3).trim())
    ? theme + ' · ' : ''
  const fail = useCallback(() => setError(true), [])

  const positions = members.map(m => [m.left, m.top, m.size].join(',')).join(';')
  const mask = [positions, life.baseline, question?.key, collapsed, motionAllowed, name, appearance, packId, app, width, height, interaction, ...frames.map(frame => frame.action), error, failed]
  useHitMap(host, root, mask.join('/'), compatible, fail, status?.maxMaskScale)

  const play = useCallback((next: Activity, index?: number, member = index, physical = false, hotspot?: string,
    silent = false, landing?: { sessionId?:string; afterRelease?:string }) => {
    flight.stop()
    pins.stop()
    if (!hotspot && (next === 'head' || next === 'pat') && !member) {
      life.head()
      if (affection.head(psychology.sootheWatch)) silent = true
    }
    if (!silent && next !== 'pat' && next !== 'tickle') {
      if (landing?.afterRelease) gesture(next, member, physical, hotspot, landing.sessionId, undefined, landing.afterRelease)
      else gesture(next, member, physical, hotspot, landing?.sessionId)
    }
    activity.play(next, index, false, hotspot)
    setPanel(undefined)
  }, [activity.play, gesture, life.head, affection.head, pins.stop, flight.stop, psychology.sootheWatch])

  const clicks = usePartClicks(interaction, blockLines || occupied || flying || !!question || failed || error,
    inputMap, hit, (point, signal) => signal ? sendPart(point, signal) : ordinaryTap(point, 1, true), chat)
  const lastLoss = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (life.lost === undefined || lastLoss.current === life.lost.requestId) return
    lastLoss.current = life.lost.requestId
    if (authorized && !origin.current && !dragging.current && !dock.active && host?.toss) {
      flight.launch(host.toss, life.lost, visual.revision, hard => play(hard ? 'dizzy' : 'land', undefined, 0, mapped))
    }
  }, [life.lost, authorized, dock.active, host, flight.launch, visual.revision, play, mapped])

  useLayoutEffect(() => {
    if (!menu && keyboard.current) {
      keyboard.current = false
      if (!occupied) root.current?.querySelector<HTMLButtonElement>(`[data-member="${selected}"]`)?.focus()
    }
  }, [menu, occupied, selected])

  useLayoutEffect(() => {
    if (hidden || (!menu && !recording && !question) || !host?.interaction) return
    const choosing = !!question || menu
    void (menu ? host.interaction(true, true, true)
      : choosing ? host.interaction(true, true)
      : host.interaction(true)).catch(fail)
    return () => {
      // A drag that started from the menu header now owns this lock.
      if (choosing && !dragging.current) void host.interaction?.(false, false).catch(() => {})
      else if (!dragging.current) void host.interaction?.(false).catch(() => {})
    }
  }, [menu, hidden, host, recording, !!question, fail])

  useLayoutEffect(() => {
    const invalidate = () => {
      clicks.cancel()
      if (origin.current || approved.current) suppressed.current = true
      approved.current = undefined
      origin.current = null
      firstClick.current = undefined
      dragging.current?.()
      dragging.current = undefined
    }
    const visibility = () => {
      setHidden(document.hidden)
      if (document.hidden) {
        keyboard.current = false
        setHovered(false)
        invalidate()
        play('idle')
      }
    }
    const dismiss = () => {
      clicks.cancel()
      if (origin.current || approved.current) invalidate()
      offers.cancel()
      mood.cancel()
      keyboard.current = false
      setHovered(false)
      setPanel(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      clicks.cancel()
      if (origin.current?.candidate?.partId || approved.current?.partId) invalidate()
      if (menu) setPanel(undefined)
      else if (!dragging.current && !recording) play('idle')
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('blur', dismiss)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', escape)
    }
  }, [play, menu, recording])

  // Layout changes must retire the previous interaction without remounting
  // a still-valid player or selecting another asset.
  useLayoutEffect(() => {
    keyboard.current = false
    setHovered(false)
    setSelected(0)
    setPanel(undefined)
    setError(false)
    return () => {
      if (origin.current || dragging.current || approved.current) suppressed.current = true
      approved.current = undefined
      origin.current = null
      firstClick.current = undefined
      dragging.current?.()
      dragging.current = undefined
    }
  }, [interaction])

  function drag(fromMenu = false, member = selected, pointerId?: number, grip?: Grip, start?: Pointer) {
    if (!host || occupied || (menu && !fromMenu) || dragging.current) return
    if (host.trackDrag && !status) return
    if (grouped && host.placeMembers && !placement.start && !fromMenu) return
    dock.detach()
    setHovered(false)
    firstClick.current = null
    setError(false)
    // Keep the originally pressed grip across intentional drag poses. A
    // move threshold alone proves neither native placement nor release.
    const candidate = !fromMenu && pointerId !== undefined && !start?.drifted ? start?.candidate : undefined
    let placed = false
    const started = () => {
      placed = true
      if (candidate) sendPart(candidate, partSignal(candidate, inputMap, 'grip'))
    }
    const released = () => {
      if (placed && candidate) return sendPart(candidate, partSignal(candidate, inputMap, 'release'))
    }
    if (placement.start && start) {
      const space = members[member]!
      const fraction = (n: number) => Math.max(0, Math.min(n, 1))
      const target = fromMenu ? undefined : member
      play('drag', target)
      dragging.current = placement.start(start.pointerId, root.current, {
        member: target,
        ...(status?.trackDrag && start.pointerType === 'mouse' && { mouse: true as const }),
        anchor: fromMenu ? [fraction(start.clientX / width), fraction(start.clientY / height)]
          : [fraction((start.clientX - space.left) / space.size), fraction((start.clientY - space.top) / space.size)],
      }, ok => {
        dragging.current = undefined
        const afterRelease = ok ? released() : undefined
        play(ok ? 'land' : 'idle', target, target, false, undefined, false, { afterRelease })
      }, started)
      return
    }
    play('drag')
    life.placement(!!grip && !fromMenu)
    const escape = pointerId === undefined || fromMenu ? undefined : attention.escape
    const finish = async (result: boolean | 'stationary', confirmed: boolean, grant?: ReleaseGrant) => {
      const ok = result === true
      life.placement(false)
      const owner = dragging.current
      const snapped = ok && confirmed && pointerId !== undefined && !fromMenu && !grant?.fast &&
        !life.prefs?.fixed && !life.prefs?.paused && await dock.tryDock()
      if (dragging.current !== owner) return
      dragging.current = undefined
      const afterRelease = ok && confirmed ? released() : undefined
      if (result === false && !grip) fail()
      // A precise or cancelled placement must also suppress the next idle
      // terrain pass. A new normal drag re-enables window attachment.
      if (life.precise) life.precise.current = !ok || !confirmed || fromMenu || pointerId === undefined || snapped === undefined
      if (snapped === undefined) return play('idle')
      const away = escape?.release(ok && confirmed && !snapped)
      if (snapped) return play('idle')
      if (away) return play('escape', undefined, member)
      const sessionId = grip && ok && confirmed ? psychology.release(!grant?.fast) : undefined
      if (ok && confirmed && grip) lift.release()
      else lift.clear()
      if (!grip || !gravity) return play(ok && (grip ? confirmed : !gravity || confirmed) ? 'land' : 'idle',
        undefined, member, false, undefined, false, { sessionId, afterRelease })
      // Reset the physical pose for flight without sending a competing stop.
      play('idle', undefined, member, false, undefined, !!afterRelease)
      if (ok && confirmed && grant && host.toss) {
        flight.launch(host.toss, grant, visual.revision,
          hard => play(hard ? 'dizzy' : 'land', undefined, member, mapped, undefined, false, { sessionId }), end => {
            if (end.status === 'entered') dock.enter(end.edge, end.requestId)
          })
      }
    }
    dragging.current = grip ? beginGrip(host, grip, visual.revision, finish, escape?.attempt, () => life.placement(false), started)
      : beginDrag(host, finish, pointerId === undefined ? undefined : { pointerId, attempt: escape?.attempt, started },
        start && (track || (!fromMenu && !grouped && !compatible && host.interaction)) ? {
          pointerId: start.pointerId, anchor: [start.clientX, start.clientY], captured: !!start.captured, revision: visual.revision, track,
        } : undefined)
  }

  function toggle(index = 0, byKey = false) {
    if (occupied) return
    clicks.cancel()
    offers.cancel()
    mood.cancel()
    approved.current = undefined
    setSelected(index)
    keyboard.current = byKey
    setHovered(false)
    origin.current = null
    firstClick.current = undefined
    setPanel(previous => previous ? undefined : 'play')
  }

  function chat(index: number) {
    if (host?.solo && !host.openChat) return manage('settings')
    play('chat', index)
    setError(false)
    if (host?.openChat) void host.openChat().catch(fail)
  }

  function manage(action: 'settings' | 'recall') {
    if (occupied || !host?.petControl) return
    setPanel(undefined)
    setError(false)
    void host.petControl(action).catch(fail)
  }

  function hit(event: { currentTarget: HTMLButtonElement; clientX: number; clientY: number }) {
    // A transparent pixel in the front button can cover a painted member.
    // Walk the same stacking order as the canvas painter, ignoring labels.
    const index = Number(event.currentTarget.dataset.member)
    for (let i = index; i >= 0; i--) {
      const button = i === index ? event.currentTarget : root.current?.querySelector(`[data-member="${i}"]`)
      const canvas = button?.querySelector('canvas')
      const point = canvas && memberHit(canvas, event.clientX, event.clientY, pet.id, i, visual.revision,
        inputMap, frames[i]?.action, mind?.catalogRevision)
      if (point) return point
    }
    return null
  }

  function missedTouch() {
    touchTrace()?.('miss')
    abortPress()
  }
  function abortPress() {
    clicks.cancel()
    approved.current = undefined
    caress.reset()
    offers.cancel()
    firstClick.current = null
    origin.current = null
    suppressed.current = true
  }
  function comfort(index: number) {
    const soothed = !index && !affection.reaction && mood.feed('comfort',undefined,false,()=>gesture('head',index))
    play('head', index, index, false, undefined, soothed)
  }

  function sendPart(point: MemberHit, signal?: PartSignal) {
    if (!signal || document.hidden || (blockLines && !(receiving && signal.gesture === 'prop')) ||
      point.petId !== pet.id || point.revision !== visual.revision || !members[point.member]) return
    return gesture(point.zone, point.member, false, locationOf(point)?.id, undefined, signal)
  }

  function touchSpot(point: MemberHit) {
    return point.hotspot?.accepts.includes('touch') && !host?.solo ? point.hotspot.id : undefined
  }

  function ordinaryTap(point: MemberHit, count: number, resolved = false) {
    const spot = touchSpot(point)
    if (!spot && point.zone === 'head') return comfort(point.member)
    if (spot) {
      const stage = !point.member && !affection.reaction && mood.feed('poke', spot, false, () => gesture(point.zone, point.member, false, spot))
      play(point.zone, point.member, point.member, false, spot, stage)
    } else {
      const deferred = !point.member && !affection.reaction && mood.enabled
      play('body', point.member, point.member, false, undefined, deferred)
      if (deferred && resolved) mood.feed('poke', undefined, false, () => gesture('body', point.member))
      else if (deferred) mood.body(count, () => gesture('body', point.member))
    }
  }

  function moved(event: Pointer) {
    const start = origin.current
    return start && start.pointerId === event.pointerId &&
      Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= dragDistance
  }

  // Attach the receipt only to this line's branch. Another speaker can
  // occupy the same bubble, even with an identical caption.
  const caption = (line?.stillCaption || (line?.partReceipt && line.textOnly)) && line.message.trim()
    ? <span ref={bubble} data-line-round={line.round}>{line.message}</span> : line?.message

  return (
    <main className={'companion ' + appearance + (compatible ? ' compatible' : '') + (grouped ? ' grouped' : '')}
      aria-label={displayName} ref={root} data-peek={collapsed} data-mind={mindStatus}
      onContextMenu={event => { event.preventDefault(); toggle() }}
      style={{ width, height, '--member-x': anchor.left + anchor.size / 2 + 'px',
        '--member-y': anchor.top + anchor.size / 2 + 'px' } as CSSProperties}>
      <div className="fairy-stage" data-tug={!lift.pose && attention.escape?.struggling || undefined} style={{ height: height - 36 }}>
        {members.map(({ left, top, size }, index) => (
          <button type="button" key={images[index]?.key ?? index} className="touch" data-member={index}
            data-sleep-stage={plays[index]?.nap?.stage}
            data-pressable={canLift && kind !== 'drag' || undefined}
            data-spin={!!flight.frame?.flight?.spin || undefined}
            style={{ left, top, width: size, height: size,
              '--flight-turn': (flight.frame?.flight?.spin ?? 0) + 'deg', '--flight-time': (flight.frame?.flight?.ms ?? 0) + 'ms' } as CSSProperties}
            aria-label={'摸摸' + displayName + (index ? '副本 ' + index : '') + '的头'}
            onContextMenu={event => {
              event.preventDefault()
              event.stopPropagation()
              if (event.button !== 2) return toggle(index)
              const point = hit(event)
              if (point) toggle(point.member)
            }}
            disabled={(occupied && !((capture || track || placement.start) && kind === 'drag')) || menu} aria-expanded={menu && selected === index} aria-keyshortcuts="Shift+F10"
            aria-description={grouped && placement.start
              ? '按住这只单独拖动，右键打开快捷菜单，按住菜单名牌拖动整组'
              : host?.solo && !host.openChat
              ? '拖动移动，双击身体打开本只设置，右键或按 Shift+F10 打开快捷菜单'
              : '拖动移动，按住 Shift 拖动不会挣脱。双击身体聊天，右键或按 Shift+F10 打开快捷菜单'}
            onMouseEnter={() => { if (!occupied && !menu) setHovered(true) }}
            onMouseLeave={() => setHovered(false)}
            onPointerLeave={() => { caress.reset(); offers.cancel() }}
            onPointerDown={event => {
              caress.reset()
              if (event.button !== 0 || !event.isPrimary || occupied) return
              const point = hit(event)
              approved.current = undefined
              mood.cancel()
              suppressed.current = !point
              origin.current = null
              if (!point) return missedTouch()
              clicks.press(point)
              const prop = offers.press(locationOf(point), point.member)
              if (prop) clicks.cancel()
              if (flying || flight.landing) {
                lift.clear()
                flight.stop()
                if (flying) void life.control({ regrab: { revision: visual.revision } }).catch(() => {})
              }
              const { clientX, clientY, pointerId, pointerType } = event
              origin.current = { member: point.member, at: performance.now(), candidate: point, clientX, clientY, pointerId, pointerType, shiftKey: event.shiftKey, prop }
              event.currentTarget.setPointerCapture?.(pointerId)
            }}
            onPointerMove={event => {
              if (!origin.current && (!index || partCaress)) {
                const point = partCaress && canCaress && event.isPrimary && !event.buttons && event.pointerType === 'mouse'
                  ? hit(event) : undefined
                const stroke = point ? partSignal(point, inputMap, 'stroke') : undefined
                const tickle = point ? partSignal(point, inputMap, 'tickle') : undefined
                const sample = caress.move(event, point?.member && !stroke && !tickle ? null : point)
                if (!sample) return
                if (point && (stroke || tickle)) {
                  clicks.cancel()
                  return sendPart(point, sample.quick ? tickle ?? stroke : stroke ?? tickle)
                }
                play(sample.kind, 0)
                if (!affection.reaction) mood.feed(sample.kind === 'pat' ? 'comfort' : 'poke', undefined, true)
                return
              }
              if (!event.isPrimary || !(event.buttons & 1) || event.pointerId !== origin.current?.pointerId) return
              const start = origin.current!
              if (!moved(event)) {
                if (start.candidate?.partId && !sameHit(start.candidate, hit(event))) {
                  start.drifted = true
                  clicks.cancel()
                }
                return
              }
              if (start.candidate?.partId && !sameHit(start.candidate, hit({ ...start, currentTarget: event.currentTarget })))
                start.drifted = true
              const force = event.shiftKey || start.shiftKey
              start.captured = !!event.currentTarget.hasPointerCapture?.(event.pointerId)
              const grip: Grip | undefined = !force && capture && start.captured
                ? { anchor: [start.clientX, start.clientY], first: event.nativeEvent } : undefined
              origin.current = null
              suppressed.current = true
              clicks.cancel()
              offers.cancel()
              mood.cancel()
              if (canLift && grip && start.candidate) lift.start(start.candidate, event.nativeEvent)
              drag(false, start.member ?? index, force ? undefined : event.pointerId, grip, start)
            }}
            onPointerCancel={event => { if (origin.current?.pointerId === event.pointerId) abortPress() }}
            onLostPointerCapture={event => { if (origin.current?.pointerId === event.pointerId) abortPress() }}
            onPointerUp={event => {
              const press = origin.current
              if (!event.isPrimary || !press || press.pointerId !== event.pointerId) return
              const point = hit(event)
              if (!point || !sameHit(press.candidate, point)) return missedTouch()
              if (moved(event) || menu || press.drifted) return abortPress()
              if (performance.now() - press.at! > 500) {
                abortPress()
                const hold = partSignal(point, inputMap, 'hold')
                if (hold && !press.prop && !question && !wake(point.member)) sendPart(point, hold)
                return
              }
              origin.current = null
              approved.current = point
              if (offers.release(locationOf(point), point.member, () => sendPart(point, partSignal(point, inputMap, 'prop')))) {
                clicks.cancel()
                suppressed.current = true
                firstClick.current = null
              }
            }}
            onKeyDown={event => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault()
                if (!event.repeat) toggle(index, true)
              }
              if (event.key === 'Enter' || event.key === ' ') suppressed.current = false
            }}
            onClick={event => {
              const release = approved.current
              approved.current = undefined
              if (suppressed.current || occupied || menu || question) return
              if (!event.detail) {
                clicks.cancel()
                if (!wake(index)) comfort(index)
                return
              }
              const point = hit(event)
              if (!point || (release && !sameHit(release, point)) ||
                ((point.hotspot || point.spatial || point.partId) && !release)) return missedTouch()
              if (wake(point.member)) return clicks.cancel()
              const spot = touchSpot(point)
              if (event.detail === 1) firstClick.current = spot ? null : point
              if (!clicks.tap(point, event, !spot && point.zone === 'body')) ordinaryTap(point, event.detail)
            }}
            onDoubleClick={event => {
              if (occupied || menu || suppressed.current || question) return
              const point = hit(event)
              if (!point || wake(point.member) || point.zone !== 'body' || touchSpot(point)) return
              mood.cancel()
              const first = firstClick.current
              if (first !== undefined && (first?.zone !== 'body' || first.member !== point.member)) return
              firstClick.current = null
              if ((point.partId || first?.partId) && !sameHit(first, point)) return clicks.cancel()
              if (clicks.claimsDouble(point)) return
              chat(point.member)
            }}>
            {images[index]}
            {life.prefs?.sleepNest && !life.paused && !recording && !live && !custom && plays[index]!.nap &&
              plays[index]!.nap!.stage !== 'return' && plays[index]!.nap!.stage !== 'sleep-rise' &&
              <Nest stage={plays[index]!.nap!.stage} turn={plays[index]!.turn} />}
            {!menu && !index && line?.ornament && line.ornament !== 'none' && Object.hasOwn(ornaments, line.ornament) &&
              <span aria-hidden="true" style={{ position: 'absolute', top: '1%', left: '40%', fontSize: size / 5, pointerEvents: 'none' }}>
                {ornaments[line.ornament]}</span>}
            {attention.typing && (!free || index === 0) && plays[index]!.kind === 'idle' &&
              <span aria-hidden="true" className="fairy-keyboard" />}
            {!menu && cue?.frame?.toy && !cue.frame.still && !cue.frame.paused && !life.reduced &&
              <i key={cue.round} aria-hidden="true" className={'fairy-toy fairy-' + cue.frame.toy} />}
            {!menu && line?.shortcut && !life.reduced && plays[index]!.kind === 'idle' && (!free || line.member === index) &&
              <i key={line.round} aria-hidden="true" className={'fairy-toy fairy-' + line.shortcut} />}
            {!menu && toy?.prop && (!free || toy.member === index) &&
              <i key={String(toy.round) + '/' + toy.prop.at} aria-hidden="true"
                style={{ animationDuration: toy.prop.duration + 'ms', animationIterationCount: 1 }}
                className={'fairy-toy fairy-' + (toy.prop.kind === 'cookie' ? 'snack' : toy.prop.kind)} />}
            {!menu && (!toy || free && toy.member !== index) && !cue && !live && feedback[plays[index]!.kind].toy &&
              <i key={plays[index]!.turn} aria-hidden="true" className={'fairy-toy fairy-' + plays[index]!.kind} />}
            {grouped && <span aria-hidden="true" className="member-label">{memberName(index)}</span>}
          </button>
        ))}
        <div className="fairy-message" data-level={live?.level} role="status">{!menu && (custom?.message || cue?.frame?.message || live?.message || (life.goodnight && '晚安，做个好梦。') ||
          (flying && line?.textOnly && line.interactionId && caption) || scene?.message || (knocking && '叩叩！') || (line ? caption :
          (kind === 'chat' && (!host?.openChat || error) ? '请在小屋打开对话' :
            dock.armed !== undefined ? '松手贴到' + (dock.armed ? '右边' : '左边') :
            attention.escape?.struggling ? '扭一扭，想溜走…' : offers.guarding ? '让我先护好它…' :
            lift.pose && kind === 'drag' ? liftMessages[lift.pose.phase] : mood.feedback ? moods[mood.feedback] : perchHint(life.target) || strideHint || life.perchNote ||
            (life.support?.walkBlocked && '前方空间不足，已停步') || (life.support?.blocked && '这里放不下，保持原姿势') || dock.reason || flight.notice || message || (failed || error ? (host?.solo ? '请重新打开本只' : '请回主窗口') : idleHint))))}</div>
      </div>
      {host?.setMask && !host.solo && !compatible && !hidden && !failed && !error && !menu && !question &&
        !story.active && !custom && !cue && !dock.active && !collapsed && !flying && kind !== 'drag' &&
        (visual.networkStrip === 'always' || (visual.networkStrip === 'hover' && hovered)) &&
        <NetworkStrip key={visual.id} host={host} />}
      {host && (!host.solo || host.solo.quota) && !life.quota && hovered && !menu && !occupied && !failed && rows.length > 0 &&
        <div className="pet-quota" role="group" aria-label={displayName + '的剩余额度'}><SummaryRows rows={rows} /></div>}
      {question && <StoryChoice key={question.key} question={question} />}
      {menu && <Menu label={panel === 'play' ? '精灵快捷菜单' : '管理精灵'}
        back={panel === 'desktop' ? () => setPanel('play') : undefined}
        close={() => setPanel(undefined)}
        heading={panel === 'play' ? (
          <div className="fairy-menu-title">
            <strong title={host ? placement.start ? '按住名牌拖动整组' : '按住名牌拖动' : undefined} onPointerDown={event => {
              if (event.button !== 0 || (!track && !placement.start) || (track && !event.isPrimary)) return
              if (track && !placement.start) root.current?.setPointerCapture?.(event.pointerId)
              event.preventDefault()
              drag(true, selected, undefined, undefined, event)
            }} onMouseDown={event => {
              if (event.button === 0 && !track && !placement.start) { event.preventDefault(); drag(true) }
            }}>
              <span>{grouped && (free ? memberName(selected) : '整组') + ' · '}{name}{!host?.solo && ' · ' + appNames[visual.runtime ?? app]}</span>
              {visual.displayId && <bdi title={visual.id}>{visual.displayId}</bdi>}
            </strong>
            <button type="button" className="menu-close" title="关闭快捷菜单 (Esc)" aria-label="关闭快捷菜单" onClick={() => setPanel(undefined)}>×</button>
          </div>
        ) : (
          <div className="fairy-menu-title">
            <strong><span>{status?.tray === false ? '桌面管理 · 无托盘' : '桌面管理'}</span></strong>
            <button type="button" className="menu-close" title="关闭快捷菜单 (Esc)" aria-label="关闭快捷菜单" onClick={() => setPanel(undefined)}>×</button>
          </div>
        )}>
        {panel === 'play' ? <>
          {modelReason && <>
            <strong className="fairy-model-reason">{modelReason}</strong>
            <button type="button" className="fairy-model-retry" onClick={() => {
              setPanel(undefined)
              for (const retry of failures.keys()) retry()
            }}>重试三维形象</button>
          </>}
          {prefix && <span className="fairy-pin-theme" title={theme}>{theme}</span>}
          {actions.length > 0 && <div className="fairy-pins" role="group" aria-label="快捷动作">
          {actions.map((id, index) => {
            if (validReference(id)) {
              const item = pins.items.get(id)
              const label = item?.name ?? (item === null ? '动作缺失' : '读取中…')
              const caption = label.slice(prefix.length)
              return <button key={id} type="button" className="fairy-action" aria-keyshortcuts={String(index + 1)}
                disabled={item === null} aria-label={label}
                aria-busy={item === undefined || pins.reading} aria-disabled={!item || pins.reading}
                data-long={item && [...caption].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0) > 8 || undefined}
                title={item ? label + ' · ' + id : item === null ? id + ' · 请在用户互动里重新选择已发布的单宠动作' : '正在读取快捷动作'}
                onClick={() => void pins.start(id, selected, () => play('idle', selected))}><span>{caption}</span></button>
            }
            const wakeButton = id === 'sleep' && selectedKind === 'sleep'
            return <button key={id} type="button" className="fairy-action"
              aria-keyshortcuts={String(index + 1)} aria-label={wakeButton ? '叫醒' : actionName(id)}
              title={`${wakeButton ? '叫醒' : actionName(id)} (${index + 1})`}
              onClick={() => wakeButton ? wake(selected) : play(id, selected)}>{wakeButton ? '叫醒' : actionName(id)}</button>
          })}
          </div>}
          {pins.issue && <span className="fairy-pin-error" role="alert">{pins.issue}</span>}
          {selectedKind !== 'idle' && <button className="fairy-stop" type="button" onClick={() => play('idle', selected)}>取消动作</button>}
          {host?.openActions && !host.solo && <button type="button" onClick={() => {
            setPanel(undefined)
            void host.openActions!().catch(fail)
          }}>{grouped ? '原件动作设置' : '动作设置'}</button>}
          {host?.openChat && <button type="button" onClick={() => chat(selected)}>聊天</button>}
          {life.quota && selectedKind === 'idle' && <button type="button" onClick={() => {
            knockQuota(visual)
            knock(life.quotaSide ?? 'right')
            setPanel(undefined)
          }}>敲敲额度条</button>}
          {life.support && !dock.active && !grouped && !host?.solo && <PerchControls visual={visual} support={life.support}
            select={(action, anchor) => { life.choosePerch(action, anchor); setPanel(undefined) }} />}
          {host?.edge && (dock.enabled ? <>
            {dock.mode !== 'edge' && <button type="button" onClick={() => { dock.select('edge'); setPanel(undefined) }}>贴边驻留</button>}
            {dock.mode !== 'peek' && <button type="button" onClick={() => { dock.select('peek'); setPanel(undefined) }}>边缘探头</button>}
            {dock.active && <button type="button" aria-label="恢复自由位置"
              onClick={() => { dock.select('free'); setPanel(undefined) }}>恢复<wbr />自由位置</button>}
          </> : <span className="fairy-pin-error">{placement.start ? '分身独立摆放时暂停贴边' : '无法可靠定位，贴边不可用'}</span>)}
          {host?.solo ? <>
            <button type="button" data-manage onClick={() => manage('settings')}>本只设置</button>
            <button type="button" onClick={() => void host.solo!.exit().catch(fail)}>退出本只</button>
          </> : host?.petControl && <button type="button" data-manage onClick={() => setPanel('desktop')}>桌面管理</button>}
          {host && <button type="button" className="fairy-hide" aria-label={grouped ? '收起整组 · ' + displayName : '收起' + displayName} onClick={() => {
            setPanel(undefined)
            void host.show(pet.id, false).catch(fail)
          }}>{grouped ? '收起整组' : '收起'}</button>}
        </> : <>
          <button type="button" onClick={() => manage('settings')}>打开小屋</button>
          <button type="button" onClick={() => manage('recall')}>
            {status?.canPosition === false ? '唤起本只' : '找回本只'}
          </button>
          {life.prefs && (['pause', 'fix', 'stop', 'home'] as const).map(action =>
            <button key={action} type="button" onClick={() => {
              setPanel(undefined)
              if (action === 'home' && (dock.active || dock.restoring)) return dock.select('free')
              void life.control(action).catch(fail)
            }}>{{ pause: life.prefs?.paused ? '恢复互动' : '暂停本只', fix: life.prefs?.fixed ? '允许移动' : '固定位置',
              stop: '结束互动', home: '回放置点' }[action]}</button>)}
          {receipt && <span className="fairy-model-reason">最近互动 · {receipt}</span>}
          <button type="button" className="fairy-back" title="返回快捷菜单 (Backspace)" onClick={() => setPanel('play')}>返回</button>
        </>}
      </Menu>}
    </main>
  )
}
