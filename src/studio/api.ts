import { invoke } from '@tauri-apps/api/core'
import type { StudioApi } from './model'
import { authorApi } from './actions/api'

export const studioApi: StudioApi = {
  author: authorApi,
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
  exportPack: (packId, libraryId, modules) => invoke('export_pack', { packId, libraryId, modules }),
}
