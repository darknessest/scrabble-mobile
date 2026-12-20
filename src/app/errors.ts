import type { MoveError } from '../core/types';
import type { ErrorText } from './types';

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
  no_dictionary: 'Dictionary loading',
};

/** e.g. "Not a word: QZX". */
export function errorText(error: MoveError, word?: string): string {
  return word ? `${ERROR_TEXT[error]}: ${word}` : ERROR_TEXT[error];
}
