/* 中国象棋规则引擎：走法生成、将军判断、困毙/将死、FEN 与 UCI 坐标转换
 * 坐标：内部 board 为 90 格数组，row 0..9 自上而下（黑方在上），col 0..8 自左而右（红方在下）
 * 棋子编码：color | type，RED=16，BLACK=32；type：1将 2士 3象 4马 5车 6炮 7兵
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.XiangqiLib = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ROWS = 10, COLS = 9, SIZE = 90;
  var RED = 16, BLACK = 32;
  var KING = 1, ADVISOR = 2, ELEPHANT = 3, HORSE = 4, ROOK = 5, CANNON = 6, PAWN = 7;
  var PIECE_CHARS = {
    red: { 1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵' },
    black: { 1: '将', 2: '士', 3: '象', 4: '马', 5: '车', 6: '炮', 7: '卒' }
  };
  var FEN_CHARS = { 1: 'k', 2: 'a', 3: 'b', 4: 'n', 5: 'r', 6: 'c', 7: 'p' };

  function idx(r, c) { return r * COLS + c; }
  function rowOf(sq) { return (sq / COLS) | 0; }
  function colOf(sq) { return sq % COLS; }
  function colorOf(p) { return p & (RED | BLACK); }
  function typeOf(p) { return p & 7; }
  function opponent(color) { return color === RED ? BLACK : RED; }

  function initialBoard() {
    var b = new Int32Array(SIZE);
    var back = [ROOK, HORSE, ELEPHANT, ADVISOR, KING, ADVISOR, ELEPHANT, HORSE, ROOK];
    for (var c = 0; c < COLS; c++) {
      b[idx(0, c)] = BLACK | back[c];
      b[idx(9, c)] = RED | back[c];
    }
    b[idx(2, 1)] = BLACK | CANNON; b[idx(2, 7)] = BLACK | CANNON;
    b[idx(7, 1)] = RED | CANNON; b[idx(7, 7)] = RED | CANNON;
    for (var pc = 0; pc < COLS; pc += 2) {
      b[idx(3, pc)] = BLACK | PAWN;
      b[idx(6, pc)] = RED | PAWN;
    }
    return b;
  }

  /** UCI 坐标：file a..i = col 0..8，rank 0..9 = 红方底线起算 → rank = 9 - row */
  function squareToUci(sq) {
    return String.fromCharCode(97 + colOf(sq)) + (9 - rowOf(sq));
  }
  function uciToSquare(s) {
    if (!s || s.length < 2) return -1;
    var c = s.charCodeAt(0) - 97;
    var r = 9 - (s.charCodeAt(1) - 48);
    if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return -1;
    return idx(r, c);
  }
  function moveToUci(from, to) { return squareToUci(from) + squareToUci(to); }

  function boardToFen(board, side) {
    var ranks = [];
    for (var r = 0; r < ROWS; r++) {
      var s = '', empty = 0;
      for (var c = 0; c < COLS; c++) {
        var p = board[idx(r, c)];
        if (!p) { empty++; continue; }
        if (empty) { s += empty; empty = 0; }
        var ch = FEN_CHARS[typeOf(p)];
        s += colorOf(p) === RED ? ch.toUpperCase() : ch;
      }
      if (empty) s += empty;
      ranks.push(s);
    }
    return ranks.join('/') + (side === RED ? ' w' : ' b') + ' - - 0 1';
  }

  function inPalace(r, c, color) {
    if (c < 3 || c > 5) return false;
    return color === RED ? (r >= 7 && r <= 9) : (r >= 0 && r <= 2);
  }

  /** 伪合法着法（不检查走后己方是否被将军），返回 [from,to] 对的数组（扁平化：append 到 out） */
  function pseudoMoves(board, color, out) {
    out = out || [];
    for (var sq = 0; sq < SIZE; sq++) {
      var p = board[sq];
      if (!p || colorOf(p) !== color) continue;
      var r = rowOf(sq), c = colOf(sq), t = typeOf(p);
      var d, rr, cc, target, mid;
      if (t === KING) {
        for (d = 0; d < 4; d++) {
          rr = r + (d === 0 ? -1 : d === 1 ? 1 : 0);
          cc = c + (d === 2 ? -1 : d === 3 ? 1 : 0);
          if (!inPalace(rr, cc, color)) continue;
          target = board[idx(rr, cc)];
          if (!target || colorOf(target) !== color) out.push(sq, idx(rr, cc));
        }
        // 飞将：同列直对且中间无子 → 王可"吃"对方王（实际用于将军判定）
        var dir = color === RED ? -1 : 1;
        for (rr = r + dir; rr >= 0 && rr < ROWS; rr += dir) {
          target = board[idx(rr, c)];
          if (!target) continue;
          if (typeOf(target) === KING && colorOf(target) !== color) out.push(sq, idx(rr, c));
          break;
        }
      } else if (t === ADVISOR) {
        for (var dr = -1; dr <= 1; dr += 2) for (var dc = -1; dc <= 1; dc += 2) {
          rr = r + dr; cc = c + dc;
          if (!inPalace(rr, cc, color)) continue;
          target = board[idx(rr, cc)];
          if (!target || colorOf(target) !== color) out.push(sq, idx(rr, cc));
        }
      } else if (t === ELEPHANT) {
        for (var d1 = -1; d1 <= 1; d1 += 2) for (var d2 = -1; d2 <= 1; d2 += 2) {
          rr = r + d1 * 2; cc = c + d2 * 2;
          if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) continue;
          if (color === RED ? rr < 5 : rr > 4) continue; // 象不过河
          mid = board[idx(r + d1, c + d2)];
          if (mid) continue; // 塞象眼
          target = board[idx(rr, cc)];
          if (!target || colorOf(target) !== color) out.push(sq, idx(rr, cc));
        }
      } else if (t === HORSE) {
        var legs = [[-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
          [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1]];
        for (var i = 0; i < 8; i++) {
          rr = r + legs[i][0]; cc = c + legs[i][1];
          if (rr < 0 || rr >= ROWS || cc < 0 || cc >= COLS) continue;
          if (board[idx(r + legs[i][2], c + legs[i][3])]) continue; // 蹩马腿
          target = board[idx(rr, cc)];
          if (!target || colorOf(target) !== color) out.push(sq, idx(rr, cc));
        }
      } else if (t === ROOK) {
        var dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (var k = 0; k < 4; k++) {
          rr = r + dirs[k][0]; cc = c + dirs[k][1];
          while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
            target = board[idx(rr, cc)];
            if (!target) { out.push(sq, idx(rr, cc)); }
            else {
              if (colorOf(target) !== color) out.push(sq, idx(rr, cc));
              break;
            }
            rr += dirs[k][0]; cc += dirs[k][1];
          }
        }
      } else if (t === CANNON) {
        var cdirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (var k2 = 0; k2 < 4; k2++) {
          var jumped = false;
          rr = r + cdirs[k2][0]; cc = c + cdirs[k2][1];
          while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) {
            target = board[idx(rr, cc)];
            if (!jumped) {
              if (!target) out.push(sq, idx(rr, cc));
              else jumped = true;
            } else if (target) {
              if (colorOf(target) !== color) out.push(sq, idx(rr, cc));
              break;
            }
            rr += cdirs[k2][0]; cc += cdirs[k2][1];
          }
        }
      } else if (t === PAWN) {
        var fwd = color === RED ? -1 : 1;
        rr = r + fwd;
        if (rr >= 0 && rr < ROWS) {
          target = board[idx(rr, c)];
          if (!target || colorOf(target) !== color) out.push(sq, idx(rr, c));
        }
        var crossed = color === RED ? r <= 4 : r >= 5;
        if (crossed) {
          for (var sc = -1; sc <= 1; sc += 2) {
            cc = c + sc;
            if (cc < 0 || cc >= COLS) continue;
            target = board[idx(r, cc)];
            if (!target || colorOf(target) !== color) out.push(sq, idx(r, cc));
          }
        }
      }
    }
    return out;
  }

  function findKing(board, color) {
    for (var sq = 0; sq < SIZE; sq++) {
      var p = board[sq];
      if (p && typeOf(p) === KING && colorOf(p) === color) return sq;
    }
    return -1;
  }

  /** sq 是否被 byColor 的棋子攻击（含飞将） */
  function isSquareAttacked(board, sq, byColor) {
    var moves = pseudoMoves(board, byColor, []);
    for (var i = 0; i < moves.length; i += 2) {
      if (moves[i + 1] === sq) return true;
    }
    return false;
  }

  function inCheck(board, color) {
    var k = findKing(board, color);
    if (k < 0) return true; // 王被吃
    return isSquareAttacked(board, k, opponent(color));
  }

  function makeMove(board, from, to) {
    var nb = board.slice();
    nb[to] = nb[from];
    nb[from] = 0;
    return nb;
  }

  /** 合法着法（走后己方不被将军），扁平 [from,to,...] */
  function legalMoves(board, color) {
    var pseudo = pseudoMoves(board, color, []);
    var out = [];
    for (var i = 0; i < pseudo.length; i += 2) {
      var from = pseudo[i], to = pseudo[i + 1];
      var nb = makeMove(board, from, to);
      if (!inCheck(nb, color)) out.push(from, to);
    }
    return out;
  }

  function hasLegalMove(board, color) {
    return legalMoves(board, color).length > 0;
  }

  function positionKey(board, side) {
    return board.join(',') + '|' + side;
  }

  return {
    ROWS: ROWS, COLS: COLS, SIZE: SIZE, RED: RED, BLACK: BLACK,
    KING: KING, ADVISOR: ADVISOR, ELEPHANT: ELEPHANT, HORSE: HORSE,
    ROOK: ROOK, CANNON: CANNON, PAWN: PAWN,
    PIECE_CHARS: PIECE_CHARS, FEN_CHARS: FEN_CHARS,
    idx: idx, rowOf: rowOf, colOf: colOf, colorOf: colorOf, typeOf: typeOf, opponent: opponent,
    initialBoard: initialBoard, boardToFen: boardToFen,
    squareToUci: squareToUci, uciToSquare: uciToSquare, moveToUci: moveToUci,
    pseudoMoves: pseudoMoves, legalMoves: legalMoves, hasLegalMove: hasLegalMove,
    inCheck: inCheck, isSquareAttacked: isSquareAttacked, findKing: findKing,
    makeMove: makeMove, positionKey: positionKey
  };
});
