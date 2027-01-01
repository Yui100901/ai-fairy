import { Channel, invoke } from '@tauri-apps/api/core'
import { queryCatalog } from '../appearance/catalog'
import type { StudioApi } from './model'
import { authorApi } from './actions/api'
import type { Phase, Preview } from '../solo/export'
import { readSolo } from '../solo/manifest'

export const studioApi: StudioApi = {
  author: authorApi,
  solo: {
    actions: () => queryCatalog({ slots: 1, entry: 'shortcut' }),
    template: () => invoke('solo_template'),
    icon: () => invoke('select_program_icon'),
    terms: input => invoke('review_solo_model', { input }),
    review: async (input, icon) => {
      const result = await invoke<Preview>('review_program', { input, icon })
      return { ...result, manifest: readSolo(JSON.stringify(result.manifest)) }
    },
    save: (approval, notify) => {
      const progress = new Channel<Phase>()
      progress.onmessage = notify
      return invoke('export_program', { approval, progress })
    },
    cancel: () => invoke('cancel_program'),
    reveal: () => invoke('reveal_program'),
  },
  listPacks: () => invoke('list_packs'),
  listBooks: () => invoke('list_books'),
  loadBook: id => invoke('load_book', { id }),
  saveBook: book => invoke('save_book', { book }),
  deleteBook: id => invoke('delete_book', { id }),
  importBook: () => invoke('import_book'),
  pickAudio: () => invoke('pick_audio'),
  readAudio: audio => invoke('read_audio', { audio }),
  exportAudio: audio => invoke('export_audio', { audio }),
  discardAudio: audio => invoke('discard_audio', { audio }),
  generate: request => invoke('generate_line_audio', { request }),
  exportBook: id => invoke('export_book', { id }),
  reviewParts: input => invoke('review_part_export', { input }),
  exportPack: (packId, libraryId, modules, partReview) =>
    invoke('export_pack', { packId, libraryId, modules, schemaVersion: 3, partReview }),
}
