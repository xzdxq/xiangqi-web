'use strict';
const assert = require('assert');
const X = require('../src/xiangqi.js');
const E = require('../src/xiangqi-engine.js');
const { RED, BLACK, idx } = X;

let passed = 0, failed = 0;
function test(name, fn) {
  const t0 = Date.now();
  try { fn(); passed++; console.log('PASS ' + name + ' (' + (Date.now() - t0) + 'ms)'); }
  catch (e) { failed++; console.error('FAIL ' + name); console.error(e); }
}

test('start position gives a legal move quickly', () => {
  const b = X.initialBoard();
  const res = E.findBestMove(b, RED, 1000);
  assert.ok(res && res.move);
  const from = X.uciToSquare(res.move.slice(0, 2));
  const to = X.uciToSquare(res.move.slice(2, 4));
  const legal = X.legalMoves(b, RED);
  let ok = false;
  for (let i = 0; i < legal.length; i += 2) if (legal[i] === from && legal[i + 1] === to) ok = true;
  assert.ok(ok, 'move must be legal: ' + res.move);
  console.log('    move=' + res.move + ' depth=' + res.depth + ' score=' + res.scoreCp + ' nodes=' + res.nodes);
});

test('captures free rook', () => {
  const b = new Int32Array(90);
  b[idx(9, 4)] = RED | X.KING;
  b[idx(0, 3)] = BLACK | X.KING;
  b[idx(5, 0)] = RED | X.ROOK;
  b[idx(5, 4)] = BLACK | X.ROOK; // 无保护
  const res = E.findBestMove(b, RED, 500);
  assert.strictEqual(res.move, 'a4e4', JSON.stringify(res));
});

test('finds mate in one', () => {
  const b = new Int32Array(90);
  b[idx(0, 4)] = BLACK | X.KING;
  b[idx(9, 3)] = RED | X.KING;
  b[idx(9, 4)] = RED | X.ROOK;  // 控制中列
  b[idx(2, 0)] = RED | X.ROOK;  // 可横移到 (0,0) 将死
  const res = E.findBestMove(b, RED, 1000);
  assert.ok(res && res.move);
  const from = X.uciToSquare(res.move.slice(0, 2));
  const to = X.uciToSquare(res.move.slice(2, 4));
  const nb = X.makeMove(b, from, to);
  assert.strictEqual(X.legalMoves(nb, BLACK).length, 0, 'chosen move ' + res.move + ' must mate, scoreCp=' + res.scoreCp);
});

test('fallback never returns illegal move in random playouts', () => {
  // 引擎 vs 随机走子 走 20 步，全部着法必须合法
  let b = X.initialBoard();
  let side = RED;
  for (let ply = 0; ply < 20; ply++) {
    const legal = X.legalMoves(b, side);
    if (legal.length === 0) break;
    let move;
    if (side === RED) {
      const r = E.findBestMove(b, RED, 150);
      move = r.move;
    } else {
      const i = Math.floor(Math.random() * (legal.length / 2)) * 2;
      move = X.moveToUci(legal[i], legal[i + 1]);
    }
    const from = X.uciToSquare(move.slice(0, 2));
    const to = X.uciToSquare(move.slice(2, 4));
    let ok = false;
    for (let i = 0; i < legal.length; i += 2) if (legal[i] === from && legal[i + 1] === to) ok = true;
    assert.ok(ok, 'illegal engine move ' + move + ' at ply ' + ply);
    b = X.makeMove(b, from, to);
    side = X.opponent(side);
  }
});

test('does not lose rook for pawn (quiescence)', () => {
  // 红车若吃 (5,4) 的黑兵会被 (0,4) 黑车反吃：应避免
  const b = new Int32Array(90);
  b[idx(9, 4)] = RED | X.KING;
  b[idx(0, 3)] = BLACK | X.KING;
  b[idx(5, 0)] = RED | X.ROOK;
  b[idx(5, 4)] = BLACK | X.PAWN;
  b[idx(0, 4)] = BLACK | X.ROOK;
  const res = E.findBestMove(b, RED, 800);
  assert.ok(res && res.move);
  assert.notStrictEqual(res.move, 'a4e4', JSON.stringify(res));
});

test('depthLimit and randomPct options work', () => {
  const b = X.initialBoard();
  const r1 = E.findBestMove(b, RED, 2000, { depthLimit: 1 });
  assert.ok(r1 && r1.move && r1.depth <= 1, JSON.stringify(r1));
  let allLegal = true;
  for (let i = 0; i < 10; i++) {
    const r = E.findBestMove(b, RED, 200, { depthLimit: 1, randomPct: 100 });
    const from = X.uciToSquare(r.move.slice(0, 2));
    const to = X.uciToSquare(r.move.slice(2, 4));
    const legal = X.legalMoves(b, RED);
    let ok = false;
    for (let k = 0; k < legal.length; k += 2) if (legal[k] === from && legal[k + 1] === to) ok = true;
    if (!ok) allLegal = false;
  }
  assert.ok(allLegal, 'random move must be legal');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
