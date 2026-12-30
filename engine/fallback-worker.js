/* 内置标准引擎 Worker：纯 JS 单线程，不需要跨源隔离（微信/QQ 内置浏览器兜底） */
importScripts('../src/xiangqi.js');
importScripts('../src/xiangqi-engine.js');

self.onmessage = function (e) {
  var msg = e.data || {};
  if (msg.type !== 'analyze') return;
  try {
    var board = new Int32Array(msg.board);
    var t0 = Date.now();
    var res = self.XiangqiEngineLib.findBestMove(board, msg.side, msg.movetime, {
      depthLimit: msg.depthLimit || 0,
      randomPct: msg.randomPct || 0,
    });
    var ms = Math.max(1, Date.now() - t0);
    if (!res || !res.move) {
      self.postMessage({ type: 'error', id: msg.id, message: '内置引擎无着法' });
      return;
    }
    self.postMessage({
      type: 'bestmove', id: msg.id, move: res.move,
      scoreCp: res.scoreCp, scoreMate: res.scoreMate,
      depth: res.depth, nodes: res.nodes, random: !!res.random, timeMs: ms,
    });
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String(err) });
  }
};
