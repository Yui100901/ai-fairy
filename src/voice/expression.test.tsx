// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import { invoke,isTauri } from '@tauri-apps/api/core'
import { defaults } from '../profiles/model'
import { VoicePreview } from '../psychology/author/VoicePreview'
import { parseRecipe } from '../psychology/validation'
import example from '../../schemas/psychology/expressive-voice.json'
import { adaptVoice } from './expression'
import { defaultTts, initialService, previewBody, resolveSpeech, scopeOf, type Service } from './tts'

vi.mock('@tauri-apps/api/core',async importOriginal=>({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  isTauri:vi.fn(()=>false), invoke:vi.fn(),
}))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks() })
const module = parseRecipe(JSON.stringify(example))
const variant = module.expressions![0]!.variants[0]!
const selected = variant.voice![1]!
const pet = defaults().pets[0]!
const ai: Service = {...initialService('openai'), enabled:true, defaults:{voice:'mock'}, instructions:true, speed:true}
const mock = (s:Service) => ({services:[s],revision:1,global:{serviceId:s.serviceId}})

test('语气配方拒绝私有说明和服务引用', () => {
  expect(() => parseRecipe(JSON.stringify(example).replace('"style":"bright"', '"instructions":"private"'))).toThrow()
  expect(() => parseRecipe(JSON.stringify(example).replace('"style":"bright"', '"serviceId":"private"'))).toThrow()
})
test('本地、兼容服务与自定义模板只收到已声明的参数，显式中性和零值优先', () => {
  const local = resolveSpeech(defaultTts())
  const {params,unsupported} = adaptVoice(local,selected)
  expect(previewBody(local.service!,params,'例')).toEqual({text:'例',speed:1.12,pitch:1.1,volume:100,voice:'',language:''})
  expect(unsupported.length).toBe(1)
  const direct = adaptVoice(resolveSpeech(mock(ai)),selected)
  expect(previewBody(ai,direct.params,'例')).toEqual({input:'例',model:'',response_format:'wav',voice:'mock',
    speed:1.12,instructions:'轻快'})
  const locked = resolveSpeech(mock(ai),{...pet,tts:{speed:1,emotion:'',scope:scopeOf(ai),volume:0}})
  expect(adaptVoice(locked,selected)).toMatchObject({changed:false,params:{volume:0,speed:1,emotion:''}})
  const http = {...initialService('http'),enabled:true,defaults:{speed:.9},
    template:'{"say":"{{text}}","feel":"{{instructions}}","rate":"{{speed}}","tone":"{{pitch}}"}'}
  const modified = adaptVoice(resolveSpeech(mock(http)),{...selected,pitch:0})
  expect(previewBody(http,modified.params,'例')).toEqual({say:'例',feel:'轻快',rate:.9*1.12,tone:0})
  expect(adaptVoice(resolveSpeech(mock(http),{...pet,tts:{pitch:0}}),selected).params.pitch).toBe(0)
  expect(adaptVoice(resolveSpeech(mock({...ai,instructions:false,speed:false})),selected).changed).toBe(false)
})
test('工作台预览只模拟参数，不联网、不展示地址或已有的私有说明', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch',fetch)
  const configured = {...ai,url:'https://private.invalid',defaults:{voice:'private-voice',instructions:'private-text'}}
  const {container} = render(<VoicePreview recipe={module} pet={pet} tts={mock(configured)}/>)
  expect(container.textContent).not.toContain('private')
  expect(screen.getByText(/规则试算需桌面版/)).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
})

test('展开时只发送配方和数值，切换替身不重复请求，迟到结果不能覆盖新输入', async()=>{
  vi.mocked(isTauri).mockReturnValue(true)
  let finish!:()=>void
  vi.mocked(invoke)
    .mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve({frozen:{mode:'off'},intensity:0} as never)}))
    .mockResolvedValueOnce({frozen:{mode:'fixed',style:'calm',lineTag:'happy-calm',speed:.92,pitch:.95},intensity:60})
  const fetch=vi.fn()
  vi.stubGlobal('fetch',fetch)
  const configured={...ai,url:'https://private.invalid',credential:'private-key',defaults:{voice:'private-voice',instructions:'private-text'}}
  const {container}=render(<VoicePreview recipe={module} pet={pet} tts={mock(configured)}/>)
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('语气预览 · 本地模拟'))
  await waitFor(()=>expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_voice_expression',{module,index:0,fields:{}}))
  fireEvent.change(screen.getByLabelText(/性格 · 外向/),{target:{value:'20'}})
  expect(await screen.findByText(/happy-calm/)).toBeTruthy()
  expect(invoke).toHaveBeenLastCalledWith('preview_voice_expression',{module,index:0,fields:{'traits.extraversion':20}})
  await act(async()=>finish())
  expect(screen.queryByText(/无声展示/)).toBeNull()
  for(const service of ['openai','http','system']) {
    fireEvent.change(screen.getByLabelText('模拟服务'),{target:{value:service}})
    const data=JSON.parse(container.querySelector('code')!.textContent!)
    expect(service==='http'?data.rate:data.speed).toBe(.92)
    expect(data).not.toHaveProperty('traits')
  }
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('private')
  expect(container.textContent).not.toContain('private')
  expect(fetch).not.toHaveBeenCalled()
})
