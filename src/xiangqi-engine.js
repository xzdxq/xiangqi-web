/* 中国象棋内置兜底引擎（纯 JS 单线程，无需 SharedArrayBuffer / 跨源隔离，可在微信内置浏览器运行）
 * Negamax + Alpha-Beta + 迭代加深 + 吃子优先排序；棋力业余级，作为 Pikafish 不可用时的兜底。
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./xiangqi.js'));
  else root.XiangqiEngineLib = factory(root.XiangqiLib);
})(typeof self !== 'undefined' ? self : this, function (X) {
  'use strict';

  var MATE = 100000;
  var VALUE = {};
  VALUE[X.KING] = 0;        // 王不计分（双方各一），被吃由搜索终局判定
  VALUE[X.ROOK] = 900;
  VALUE[X.CANNON] = 450;
  VALUE[X.HORSE] = 400;
  VALUE[X.ELEPHANT] = 200;
  VALUE[X.ADVISOR] = 200;
  VALUE[X.PAWN] = 100;

  function pieceScore(p, r, c) {
    var t = X.typeOf(p);
    var v = VALUE[t] || 0;
    if (t === X.PAWN) {
      if (X.colorOf(p) === X.RED) {
        if (r <= 6) v += (6 - r) * 15;       // 过河前推进
        if (r <= 4) v += 40;                  // 过河后
        if (c >= 3 && c <= 5) v += 10;
      } else {
        if (r >= 3) v += (r - 3) * 15;
        if (r >= 5) v += 40;
        if (c >= 3 && c <= 5) v += 10;
      }
    } else if (t === X.HORSE || t === X.CANNON) {
      v += 8 - Math.abs(c - 4) * 2;           // 略偏中路
    } else if (t === X.ROOK) {
      v += (r >= 3 && r <= 6) ? 10 : 0;
    }
    return v;
  }

  /** 红方视角静态评估（越大红优） */
  function evaluateRed(board) {
    var red = 0, black = 0;
    for (var sq = 0; sq < 90; sq++) {
      var p = board[sq];
      if (!p) continue;
      var s = pieceScore(p, X.rowOf(sq), X.colOf(sq));
      if (X.colorOf(p) === X.RED) red += s; else black += s;
    }
    return red - black;
  }

  var nodes = 0;
  var deadline = 0;
  var aborted = false;

  function orderMoves(board, moves) {
    var n = moves.length / 2;
    var arr = new Array(n);
    for (var i = 0; i < n; i++) {
      var from = moves[i * 2], to = moves[i * 2 + 1];
      var cap = board[to];
      var capV = cap ? (VALUE[X.typeOf(cap)] || 0) - (VALUE[X.typeOf(board[from])] || 0) / 10 : -1;
      arr[i] = [capV, from, to];
    }
    arr.sort(function (a, b) { return b[0] - a[0]; });
    var out = new Array(n * 2);
    for (var k = 0; k < n; k++) { out[k * 2] = arr[k][1]; out[k * 2 + 1] = arr[k][2]; }
    return out;
  }

  function scoreSign(board, side) {
    return side === X.RED ? evaluateRed(board) : -evaluateRed(board);
  }

  function negamax(board, side, depth, alpha, beta, ply) {
    nodes++;
    if ((nodes & 255) === 0 && Date.now() >= deadline) aborted = true;
    if (aborted) return 0;
    if (depth <= 0) return scoreSign(board, side);
    var moves = X.legalMoves(board, side);
    if (moves.length === 0) return -(MATE - ply); // 将死或困毙
    moves = orderMoves(board, moves);
    var best = -MATE * 2;
    for (var i = 0; i < moves.length; i += 2) {
      var nb = X.makeMove(board, moves[i], moves[i + 1]);
      var sc = -negamax(nb, X.opponent(side), depth - 1, -beta, -alpha, ply + 1);
      if (aborted) return 0;
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) break;
    }
    return best;
  }

  /**
   * @param board Int32Array(90)
   * @param side RED(16) / BLACK(32)
   * @param timeMs 思考时间
   * @return {from,to,move,scoreCp,scoreMate,depth,nodes} 无合法着法返回 null
   */
  function findBestMove(board, side, timeMs) {
    var root = X.legalMoves(board, side);
    if (root.length === 0) return null;
    nodes = 0;
    aborted = false;
    var start = Date.now();
    deadline = start + Math.max(100, timeMs || 1000);
    var ordered = orderMoves(board, root);
    var bestFrom = ordered[0], bestTo = ordered[1];
    var bestScore = 0, bestDepth = 0;
    for (var depth = 2; depth <= 6; depth++) {
      var alpha = -MATE * 2;
      var iterFrom = -1, iterTo = -1;
      for (var i = 0; i < ordered.length; i += 2) {
        var from = ordered[i], to = ordered[i + 1];
        var nb = X.makeMove(board, from, to);
        var sc = -negamax(nb, X.opponent(side), depth - 1, -MATE * 2, -alpha, 1);
        if (aborted) break;
        if (sc > alpha) {
          alpha = sc;
          iterFrom = from;
          iterTo = to;
        }
      }
      if (aborted) break;
      if (iterFrom >= 0) {
        bestFrom = iterFrom; bestTo = iterTo; bestScore = alpha; bestDepth = depth;
      }
      if (bestScore > MATE - 1000 || Date.now() >= deadline) break;
    }
    var mate = Math.abs(bestScore) >= MATE - 1000;
    return {
      from: bestFrom,
      to: bestTo,
      move: X.moveToUci(bestFrom, bestTo),
      scoreCp: mate ? null : bestScore,
      scoreMate: mate ? (bestScore > 0 ? 1 : -1) : null,
      depth: bestDepth,
      nodes: nodes,
    };
  }

  return { findBestMove: findBestMove, evaluateRed: evaluateRed };
});
