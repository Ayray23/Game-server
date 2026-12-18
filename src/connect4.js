'use strict';

const ROWS = 6;
const COLS = 7;
const DIRS = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

const empty = () => Array(ROWS * COLS).fill(null);

function dropRow(board, col) {
  if (!Number.isInteger(col) || col < 0 || col >= COLS) return -1;
  for (let row = ROWS - 1; row >= 0; row--) {
    if (board[row * COLS + col] === null) return row;
  }
  return -1;
}

function hasFour(board, slot) {
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      if (board[row * COLS + col] !== slot) continue;
      for (const [dr, dc] of DIRS) {
        let count = 1;
        for (let k = 1; k < 4; k++) {
          const rr = row + dr * k;
          const cc = col + dc * k;
          if (
            rr >= 0 &&
            rr < ROWS &&
            cc >= 0 &&
            cc < COLS &&
            board[rr * COLS + cc] === slot
          ) {
            count++;
          } else {
            break;
          }
        }
        if (count >= 4) return true;
      }
    }
  }
  return false;
}

function drop(board, col, slot) {
  const row = dropRow(board, col);
  if (row < 0) return null;
  const next = board.slice();
  const index = row * COLS + col;
  next[index] = slot;
  const win = hasFour(next, slot);
  const draw = !win && next.every((cell) => cell !== null);
  return { board: next, last: index, win, draw };
}

function legalCols(board) {
  const cols = [];
  for (let col = 0; col < COLS; col++) {
    if (dropRow(board, col) >= 0) cols.push(col);
  }
  return cols;
}

module.exports = { ROWS, COLS, empty, dropRow, hasFour, drop, legalCols };
