import type { MoveError } from '../core/types';
import type { DictState, ErrorText } from './types';

export const ERROR_TEXT: ErrorText = {
  game_over: 'Game is over',
  not_your_turn: 'Not your turn',
  no_tiles: 'Place tiles first',
  bad_cell: 'Not on the board',
  duplicate_cell: 'Two tiles in one cell',
  not_in_rack: 'Tile not in rack',
  bad_letter: 'Pick a letter',
  occupied: 'Cell taken',
  not_aligned: 'Tiles not in one line',
  gap: 'Gap in the word',
  must_cover_center: 'Cover the centre',
  not_connected: 'Must touch a word',
  too_short: 'Word too short',
  invalid_word: 'Not a word',
  bag_too_small: 'Bag too small',
  no_dictionary: 'No dictionary',
};

/** e.g. "Not a word: QZX". dict: the session dictionary's state; without a word list the text says whether one is on its way. */
export function errorText(error: MoveError, word?: string, dict?: DictState): string {
  // 'ready' too: it is stored on this device and still being read into memory (a failed read turns it to 'error').
  if (error === 'no_dictionary' && (dict === 'downloading' || dict === 'ready')) return 'Dictionary loading';
  return word ? `${ERROR_TEXT[error]}: ${word}` : ERROR_TEXT[error];
}
