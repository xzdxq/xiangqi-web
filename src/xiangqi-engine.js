/* 中国象棋内置引擎（纯 JS 单线程，无需 SharedArrayBuffer，微信内置浏览器也能跑）
 * 搜索：迭代加深 Negamax + Alpha-Beta + 置换表(Zobrist) + 吃子静态延伸(quiescence) + MVV-LVA/PV 排序
 * 评估：子力 + 位置分（兵过河/马炮中路/车活跃/士象守家）
 * 支持 opts.depthLimit 限深、opts.randomPct 随机走子概率（棋力分级用）
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./xiangqi.js'));
  else root.XiangqiEngineLib = factory(root.XiangqiLib);
})(typeof self !== 'undefined' ? self : this, function (X) {
  'use strict';

  var MATE = 100000;
  var INF = MATE * 2;
  var FLAG_EXACT = 0, FLAG_LOWER = 1, FLAG_UPPER = 2;

  var VALUE = {};
  VALUE[X.KING] = 0;
  VALUE[X.ROOK] = 900;
  VALUE[X.CANNON] = 450;
  VALUE[X.HORSE] = 400;
  VALUE[X.ELEPHANT] = 200;
  VALUE[X.ADVISOR] = 200;
  VALUE[X.PAWN] = 100;

  // Zobrist：每格 14 种棋子（7 类 × 2 色）
  var Z1 = new Int32Array(90 * 14);
  var Z2 = new Int32Array(90 * 14);
  (function () {
    var a = 20261231;
    function rnd() {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) | 0;
    }
    for (var i = 0; i < 90 * 14; i++) { Z1[i] = rnd(); Z2[i] = rnd(); }
  })();

  function pcode(p) { return (X.colorOf(p) === X.RED ? 0 : 7) + (X.typeOf(p) - 1); }

  // ---------- 评估 ----------
  /** 以红方视角（r=9 为红底线）的位置分；黑方调用方先镜像 r = 9 - r */
  function posBonus(t, r, c) {
    var center = 4 - Math.abs(c - 4);
    if (t === X.PAWN) {
      var v = center * 4;
      if (r <= 6) v += (6 - r) * 12;
      if (r <= 4) v += 45;   // 过河
      if (r <= 2) v += 20;   // 逼近九宫
      return v;
    }
    if (t === X.HORSE) return center * 7 + (r <= 6 ? (6 - r) * 5 : (r - 6) * -3);
    if (t === X.CANNON) return center * 5 + (r <= 6 ? (6 - r) * 3 : 0);
    if (t === X.ROOK) return center * 3 + (r <= 6 ? (6 - r) * 4 : 0);
    if (t === X.ADVISOR || t === X.ELEPHANT) return r >= 7 ? 8 : -8;
    return 0;
  }

  function evaluateRed(board) {
    var red = 0, black = 0;
    for (var sq = 0; sq < 90; sq++) {
      var p = board[sq];
      if (!p) continue;
      var t = X.typeOf(p);
      var r = (sq / 9) | 0, c = sq % 9;
      if (X.colorOf(p) === X.RED) {
        red += VALUE[t] + posBonus(t, r, c);
      } else {
        black += VALUE[t] + posBonus(t, 9 - r, c);
      }
    }
    return red - black;
  }

  // ---------- 快速将军检测 ----------
  function kingSquare(board, color) {
    var r0 = color === X.RED ? 7 : 0;
    for (var r = r0; r <= r0 + 2; r++) {
      for (var c = 3; c <= 5; c++) {
        var p = board[r * 9 + c];
        if (p && X.typeOf(p) === X.KING && X.colorOf(p) === color) return r * 9 + c;
      }
    }
    return -1;
  }

  function isChecked(board, color) {
    var ksq = kingSquare(board, color);
    if (ksq < 0) return true;
    var kr = (ksq / 9) | 0, kc = ksq % 9;
    var enemy = color === X.RED ? X.BLACK : X.RED;
    // 直线：车 / 炮（隔一子）/ 飞将
    var dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (var d = 0; d < 4; d++) {
      var dr = dirs[d][0], dc = dirs[d][1];
      var r = kr + dr, c = kc + dc;
      var first = 0;
      while (r >= 0 && r < 10 && c >= 0 && c < 9) {
        var p = board[r * 9 + c];
        if (p) {
          if (!first) {
            if (X.colorOf(p) === enemy) {
              var t = X.typeOf(p);
              if (t === X.ROOK) return true;
              if (t === X.KING && dc === 0) return true;
            }
            first = 1;
          } else {
            if (X.colorOf(p) === enemy && X.typeOf(p) === X.CANNON) return true;
            break;
          }
        }
        r += dr; c += dc;
      }
    }
    // 马（含蹩腿）
    var hops = [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2]];
    for (var i = 0; i < 8; i++) {
      var ar = kr + hops[i][0], ac = kc + hops[i][1];
      if (ar < 0 || ar > 9 || ac < 0 || ac > 8) continue;
      var hp = board[ar * 9 + ac];
      if (!hp || X.colorOf(hp) !== enemy || X.typeOf(hp) !== X.HORSE) continue;
      var lr = ar + (hops[i][0] === 2 ? -1 : hops[i][0] === -2 ? 1 : 0);
      var lc = ac + (hops[i][1] === 2 ? -1 : hops[i][1] === -2 ? 1 : 0);
      if (!board[lr * 9 + lc]) return true;
    }
    // 兵 / 卒
    if (enemy === X.BLACK) {
      if (kr > 0 && board[(kr - 1) * 9 + kc] === (X.BLACK | X.PAWN)) return true;
      if (kr >= 5) {
        if (kc > 0 && board[kr * 9 + kc - 1] === (X.BLACK | X.PAWN)) return true;
        if (kc < 8 && board[kr * 9 + kc + 1] === (X.BLACK | X.PAWN)) return true;
      }
    } else {
      if (kr < 9 && board[(kr + 1) * 9 + kc] === (X.RED | X.PAWN)) return true;
      if (kr <= 4) {
        if (kc > 0 && board[kr * 9 + kc - 1] === (X.RED | X.PAWN)) return true;
        if (kc < 8 && board[kr * 9 + kc + 1] === (X.RED | X.PAWN)) return true;
      }
    }
    return false;
  }

  // ---------- 搜索状态 ----------
  var sb = new Int32Array(90);
  var h1 = 0, h2 = 0;
  var nodes = 0;
  var deadline = 0;
  var aborted = false;
  var tt = null;
  var movesBuf = [];
  var legalBuf = [];
  var scoreBuf = [];
  var capStack = [];
  var moveStack = [];

  function hashKey() {
    return (h1 & 0x3fffffff) * 4194304 + (h2 & 0x3fffff);
  }
  function hashAdd(sq, p) {
    if (!p) return;
    var i = sq * 14 + pcode(p);
    h1 ^= Z1[i]; h2 ^= Z2[i];
  }
  function make(mv) {
    var from = mv >> 7, to = mv & 127;
    var p = sb[from], cap = sb[to];
    if (cap) { var ci = to * 14 + pcode(cap); h1 ^= Z1[ci]; h2 ^= Z2[ci]; }
    var fi = from * 14 + pcode(p), ti = to * 14 + pcode(p);
    h1 ^= Z1[fi] ^ Z1[ti]; h2 ^= Z2[fi] ^ Z2[ti];
    sb[to] = p; sb[from] = 0;
    return cap;
  }
  function unmake(mv, cap) {
    var from = mv >> 7, to = mv & 127;
    var p = sb[to];
    var fi = from * 14 + pcode(p), ti = to * 14 + pcode(p);
    h1 ^= Z1[fi] ^ Z1[ti]; h2 ^= Z2[fi] ^ Z2[ti];
    if (cap) { var ci = to * 14 + pcode(cap); h1 ^= Z1[ci]; h2 ^= Z2[ci]; }
    sb[from] = p; sb[to] = cap;
  }

  function bufAt(arr, ply) {
    var b = arr[ply];
    if (!b) { b = []; arr[ply] = b; }
    return b;
  }

  function scoreSign(side) {
    var red = evaluateRed(sb);
    return side === X.RED ? red + 6 : -red + 6;
  }

  function tick() {
    nodes++;
    if ((nodes & 255) === 0 && Date.now() >= deadline) aborted = true;
  }

  /** 吃子静态延伸：只搜索吃子，避免地平线效应白送子 */
  function qsearch(side, alpha, beta, ply) {
    tick();
    if (aborted) return 0;
    var stand = scoreSign(side);
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    if (ply > 40) return stand;

    var mb = bufAt(movesBuf, ply);
    mb.length = 0;
    X.pseudoMoves(sb, side, mb);
    var caps = bufAt(legalBuf, ply);
    var scs = bufAt(scoreBuf, ply);
    caps.length = 0; scs.length = 0;
    for (var i = 0; i < mb.length; i += 2) {
      var from = mb[i], to = mb[i + 1];
      var cap = sb[to];
      if (!cap || X.colorOf(cap) === side) continue;
      caps.push((from << 7) | to);
      scs.push((VALUE[X.typeOf(cap)] || 0) * 16 - (VALUE[X.typeOf(sb[from])] || 0));
    }
    // 选择排序（按吃子价值）
    for (var a = 0; a < caps.length; a++) {
      var bi = a;
      for (var b = a + 1; b < caps.length; b++) if (scs[b] > scs[bi]) bi = b;
      if (bi !== a) {
        var tm = caps[a]; caps[a] = caps[bi]; caps[bi] = tm;
        var ts = scs[a]; scs[a] = scs[bi]; scs[bi] = ts;
      }
    }
    var opp = X.opponent(side);
    for (var k = 0; k < caps.length; k++) {
      var mv = caps[k];
      var cc = make(mv);
      if (isChecked(sb, side)) { unmake(mv, cc); continue; }
      var sc = -qsearch(opp, -beta, -alpha, ply + 1);
      unmake(mv, cc);
      if (aborted) return 0;
      if (sc >= beta) return sc;
      if (sc > alpha) alpha = sc;
    }
    return alpha;
  }

  function negamax(side, depth, alpha, beta, ply) {
    tick();
    if (aborted) return 0;
    if (depth <= 0) return qsearch(side, alpha, beta, ply);

    var key = hashKey();
    var entry = tt.get(key);
    var ttMove = 0;
    if (entry) {
      ttMove = entry.move;
      if (entry.depth >= depth) {
        if (entry.flag === FLAG_EXACT) return entry.score;
        if (entry.flag === FLAG_LOWER) { if (entry.score > alpha) alpha = entry.score; }
        else if (entry.score < beta) beta = entry.score;
        if (alpha >= beta) return entry.score;
      }
    }
    var origAlpha = alpha;

    var mb = bufAt(movesBuf, ply);
    mb.length = 0;
    X.pseudoMoves(sb, side, mb);
    var legal = bufAt(legalBuf, ply);
    var scs = bufAt(scoreBuf, ply);
    legal.length = 0; scs.length = 0;
    var n = mb.length / 2;
    var tmpCaps = bufAt(capStack, ply);
    tmpCaps.length = n;
    for (var i = 0; i < n; i++) {
      var from = mb[i * 2], to = mb[i * 2 + 1];
      var mv = (from << 7) | to;
      var cap = make(mv);
      var legalOk = !isChecked(sb, side);
      unmake(mv, cap);
      if (!legalOk) continue;
      legal.push(mv);
      var s;
      if (mv === ttMove) s = 1e9;
      else if (cap) s = (VALUE[X.typeOf(cap)] || 0) * 16 - (VALUE[X.typeOf(sb[from])] || 0);
      else s = -1;
      scs.push(s);
    }
    if (legal.length === 0) return -(MATE - ply); // 将死或困毙
    // 选择排序（PV/吃子在前）
    for (var a = 0; a < legal.length; a++) {
      var bi = a;
      for (var b = a + 1; b < legal.length; b++) if (scs[b] > scs[bi]) bi = b;
      if (bi !== a) {
        var tm = legal[a]; legal[a] = legal[bi]; legal[bi] = tm;
        var ts = scs[a]; scs[a] = scs[bi]; scs[bi] = ts;
      }
    }
    var opp = X.opponent(side);
    var best = -INF, bestMove = legal[0];
    for (var k = 0; k < legal.length; k++) {
      var m = legal[k];
      var c2 = make(m);
      var sc = -negamax(opp, depth - 1, -beta, -alpha, ply + 1);
      unmake(m, c2);
      if (aborted) return 0;
      if (sc > best) { best = sc; bestMove = m; }
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) break;
    }
    if (best > -MATE + 1000 && best < MATE - 1000) {
      var flag = best <= origAlpha ? FLAG_UPPER : best >= beta ? FLAG_LOWER : FLAG_EXACT;
      tt.set(key, { depth: depth, score: best, flag: flag, move: bestMove });
    }
    return best;
  }

  /**
   * @param board Int32Array(90)
   * @param side RED(16) / BLACK(32)
   * @param timeMs 思考时间
   * @param opts {depthLimit: 最大深度(0=默认8), randomPct: 随机走子概率百分比 0~100}
   * @return {from,to,move,scoreCp,scoreMate,depth,nodes,random} 无合法着法返回 null
   */
  function findBestMove(board, side, timeMs, opts) {
    opts = opts || {};
    var depthLimit = opts.depthLimit > 0 ? opts.depthLimit : 8;
    var randomPct = opts.randomPct || 0;
    var root = X.legalMoves(board, side);
    if (root.length === 0) return null;
    if (randomPct > 0 && Math.random() * 100 < randomPct) {
      var ri = Math.floor(Math.random() * (root.length / 2)) * 2;
      return {
        from: root[ri], to: root[ri + 1], move: X.moveToUci(root[ri], root[ri + 1]),
        scoreCp: 0, scoreMate: null, depth: 0, nodes: 0, random: true,
      };
    }

    // 初始化搜索棋盘与哈希
    sb.set(board);
    h1 = 0; h2 = 0;
    for (var sq = 0; sq < 90; sq++) hashAdd(sq, sb[sq]);
    tt = new Map();
    nodes = 0;
    aborted = false;
    var start = Date.now();
    deadline = start + Math.max(100, timeMs || 1000);

    // 根着法
    var rootMoves = [];
    for (var i = 0; i < root.length; i += 2) {
      rootMoves.push(((root[i] << 7) | root[i + 1]));
    }
    rootMoves.sort(function (ma, mb) {
      var ca = sb[ma & 127], cb = sb[mb & 127];
      var sa = ca ? (VALUE[X.typeOf(ca)] || 0) * 16 - (VALUE[X.typeOf(sb[ma >> 7])] || 0) : -1;
      var sbv = cb ? (VALUE[X.typeOf(cb)] || 0) * 16 - (VALUE[X.typeOf(sb[mb >> 7])] || 0) : -1;
      return sbv - sa;
    });

    var opp = X.opponent(side);
    var bestMove = rootMoves[0];
    var bestScore = 0, bestDepth = 0;
    for (var depth = 1; depth <= depthLimit; depth++) {
      var alpha = -INF;
      var iterBest = 0;
      for (var r = 0; r < rootMoves.length; r++) {
        var mv = rootMoves[r];
        var cap = make(mv);
        var sc = -negamax(opp, depth - 1, -INF, -alpha, 1);
        unmake(mv, cap);
        if (aborted) break;
        if (sc > alpha) { alpha = sc; iterBest = mv; }
      }
      if (aborted) break;
      if (iterBest) { bestMove = iterBest; bestScore = alpha; bestDepth = depth; }
      // 下轮先搜本轮最佳
      var idx = rootMoves.indexOf(bestMove);
      if (idx > 0) { rootMoves.splice(idx, 1); rootMoves.unshift(bestMove); }
      if (bestScore > MATE - 1000 || bestScore < -MATE + 1000) break;
      if (Date.now() >= deadline) break;
    }
    var from = bestMove >> 7, to = bestMove & 127;
    var mate = Math.abs(bestScore) >= MATE - 1000;
    return {
      from: from, to: to, move: X.moveToUci(from, to),
      scoreCp: mate ? null : bestScore,
      scoreMate: mate ? (bestScore > 0 ? 1 : -1) : null,
      depth: bestDepth, nodes: nodes, random: false,
    };
  }

  return { findBestMove: findBestMove, evaluateRed: evaluateRed };
});
