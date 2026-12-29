'use strict';
const assert = require('assert');
const X = require('../src/xiangqi.js');
const { RED, BLACK, idx } = X;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.error('FAIL ' + name); console.error(e); }
}

test('initial FEN matches standard start position', () => {
  const b = X.initialBoard();
  assert.strictEqual(X.boardToFen(b, RED), 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1');
});

test('initial legal move count is 44', () => {
  const b = X.initialBoard();
  assert.strictEqual(X.legalMoves(b, RED).length / 2, 44);
  assert.strictEqual(X.legalMoves(b, BLACK).length / 2, 44);
});

test('UCI mapping and classic cannon move h2e2', () => {
  assert.strictEqual(X.squareToUci(idx(7, 7)), 'h2');
  assert.strictEqual(X.uciToSquare('e2'), idx(7, 4));
  assert.strictEqual(X.moveToUci(idx(7, 7), idx(7, 4)), 'h2e2');
  const b = X.initialBoard();
  const moves = X.legalMoves(b, RED);
  let found = false;
  for (let i = 0; i < moves.length; i += 2) {
    if (X.moveToUci(moves[i], moves[i + 1]) === 'h2e2') found = true;
  }
  assert.ok(found, 'h2e2 should be legal');
  // 走后 FEN：红炮移到 e2 路
  const nb = X.makeMove(b, idx(7, 7), idx(7, 4));
  assert.strictEqual(X.boardToFen(nb, BLACK), 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1');
});

test('horse leg blocking', () => {
  const b = X.initialBoard();
  // 红马 (9,1)，马腿 (8,1) 为空 → 可到 (7,0)/(7,2)
  let m = X.legalMoves(b, RED);
  const has = (f, t) => { for (let i = 0; i < m.length; i += 2) if (m[i] === f && m[i + 1] === t) return true; return false; };
  assert.ok(has(idx(9, 1), idx(7, 2)));
  // 在 (8,1) 放红兵蹩马腿 → 不可走
  b[idx(8, 1)] = RED | X.PAWN;
  m = X.legalMoves(b, RED);
  assert.ok(!has(idx(9, 1), idx(7, 2)));
});

test('elephant eye block and cannot cross river', () => {
  const b = X.initialBoard();
  // 红相 (9,2) 可到 (7,0)/(7,4)；(7,4) 眼在 (8,3)
  let m = X.legalMoves(b, RED);
  const has = (f, t) => { for (let i = 0; i < m.length; i += 2) if (m[i] === f && m[i + 1] === t) return true; return false; };
  assert.ok(has(idx(9, 2), idx(7, 4)));
  b[idx(8, 3)] = RED | X.PAWN; // 塞象眼
  m = X.legalMoves(b, RED);
  assert.ok(!has(idx(9, 2), idx(7, 4)));
});

test('flying general prohibition and detection', () => {
  const b = new Int32Array(90);
  b[idx(0, 4)] = BLACK | X.KING;
  b[idx(9, 4)] = RED | X.KING;
  b[idx(5, 4)] = RED | X.ROOK; // 中路上挡子
  // 红车移开中路 → 双将照面 → 非法
  const m = X.legalMoves(b, RED);
  let illegal = false;
  for (let i = 0; i < m.length; i += 2) {
    if (m[i] === idx(5, 4) && X.colOf(m[i + 1]) !== 4) illegal = true;
  }
  assert.ok(!illegal, 'rook must not leave the central file');
  // 移除挡子后红方处于被将军（飞将）
  b[idx(5, 4)] = 0;
  assert.ok(X.inCheck(b, RED));
});

test('check detection by rook and legal replies', () => {
  const b = new Int32Array(90);
  b[idx(0, 4)] = BLACK | X.KING;
  b[idx(9, 4)] = RED | X.KING;
  b[idx(3, 4)] = BLACK | X.ROOK; // 黑车将红帅
  b[idx(9, 0)] = RED | X.ROOK;
  b[idx(0, 0)] = BLACK | X.ROOK; // 避免照面干扰
  assert.ok(X.inCheck(b, RED));
  const m = X.legalMoves(b, RED);
  assert.ok(m.length > 0);
  // 所有走后都不能仍被将军
  for (let i = 0; i < m.length; i += 2) {
    const nb = X.makeMove(b, m[i], m[i + 1]);
    assert.ok(!X.inCheck(nb, RED), 'reply must resolve check');
  }
});

test('checkmate: no legal moves', () => {
  const b = new Int32Array(90);
  b[idx(0, 4)] = BLACK | X.KING;
  // 红帅 (9,4)，被黑双车封锁：黑车 (9,0) 横将、黑车 (8,4) 纵将？
  // 构造：红帅 (9,4)；黑车 (9,3)? 用经典局面：黑车 (7,4) 将军，红帅只能吃/躲，用黑车 (0,4)?? 简化：
  b[idx(9, 4)] = RED | X.KING;
  b[idx(8, 3)] = BLACK | X.ROOK; // 横线控制 (8,4)? 车在(8,3)控制第8行 & 第3列
  b[idx(7, 4)] = BLACK | X.ROOK; // 将红帅
  // 红帅在 (9,4)：可上 (8,4)? 被 (8,3) 车横控；左 (9,3)? 不在九宫之外? (9,3)在九宫内; 被(8,3)车纵控；右 (9,5) 被? 无
  b[idx(6, 5)] = BLACK | X.ROOK; // 控第5列 → (9,5) 被将军
  const m = X.legalMoves(b, RED);
  assert.strictEqual(m.length, 0, 'should be checkmated, moves=' + m.join(','));
  assert.ok(X.inCheck(b, RED));
});
// 上面构造需要验证真无解；若失败会打印

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);
