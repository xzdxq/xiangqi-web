(function () {
  'use strict';
  var X = window.XiangqiLib;
  var RED = X.RED, BLACK = X.BLACK;
  function $(id) { return document.getElementById(id); }

  var state = {
    board: X.initialBoard(),
    turn: RED,
    history: [],          // {from,to}
    mySide: RED,
    mode: 'assist',
    thinkMs: 2000,
    level: 'medium',
    selected: -1,
    legal: [],
    gameOver: '',         // '' | 'red' | 'black' | 'draw'
    reqId: 0,
    thinking: false,
    suggestion: null,     // {from,to,move,scoreCp,scoreMate,depth,nodes}
    repetitions: {},
  };
  var engine = { worker: null, ready: false, status: 'init', progress: '', threads: 0, retries: 0, fallback: null };

  // ---------- 设置持久化 ----------
  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem('xiangqi-web-v1') || '{}');
      if (s.mySide === RED || s.mySide === BLACK) state.mySide = s.mySide;
      if (s.mode === 'assist' || s.mode === 'practice') state.mode = s.mode;
      if ([500, 1000, 2000, 5000].indexOf(Number(s.thinkMs)) >= 0) state.thinkMs = Number(s.thinkMs);
      if (LEVELS[s.level]) state.level = s.level;
    } catch (e) { /* 忽略损坏的本地设置 */ }
  }
  function saveSettings() {
    try {
      localStorage.setItem('xiangqi-web-v1', JSON.stringify({
        mySide: state.mySide, mode: state.mode, thinkMs: state.thinkMs, level: state.level,
      }));
    } catch (e) { /* ignore */ }
  }

  var LEVELS = {
    rookie: { name: '入门', depthLimit: 1, randomPct: 35 },
    easy: { name: '初级', depthLimit: 2, randomPct: 10 },
    medium: { name: '中级', depthLimit: 4, randomPct: 0 },
    hard: { name: '高级', depthLimit: 6, randomPct: 0 },
    master: { name: '大师', depthLimit: 0, randomPct: 0 },
  };

  function sideName(c) { return c === RED ? '红方' : '黑方'; }

  // ---------- 引擎 ----------
  function pikafishPossible() {
    return self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined' &&
      location.search.indexOf('fallback=1') < 0;
  }

  function boot() {
    if (!pikafishPossible()) {
      // 微信/QQ 内置浏览器、无痕模式等拿不到跨源隔离：用内置引擎兜底，页面照常可用
      engine.status = 'no-coi';
      startFallback();
      updatePanel();
      return;
    }
    if (state.level === 'master') {
      var kick = function () { if (!engine.worker) startEngine(); };
      if (document.readyState === 'complete') setTimeout(kick, 350);
      else window.addEventListener('load', function () { setTimeout(kick, 350); });
    } else {
      startFallback();
    }
    updatePanel();
  }

  /** 内置标准引擎兜底（纯 JS 单线程 Worker，不需要跨源隔离，微信内置浏览器也能跑） */
  function startFallback() {
    if (engine.fallback) return true;
    try {
      var w = new Worker('engine/fallback-worker.js');
      w.onmessage = function (e) { onFallbackMsg(e.data || {}); };
      w.onerror = function () { engine.fallback = null; updatePanel(); };
      engine.fallback = w;
    } catch (err) {
      engine.fallback = null;
    }
    return !!engine.fallback;
  }

  /** 切换 AI 棋力档位：入门~高级用内置引擎（限深/随机），大师用 Pikafish 职业级 */
  function switchLevel(val) {
    state.level = LEVELS[val] ? val : 'medium';
    saveSettings();
    if (state.level === 'master') {
      if (pikafishPossible()) {
        if (!engine.worker) {
          engine.retries = 0;
          engine.status = 'init';
          startEngine();
        }
      } else {
        engine.status = 'no-coi';
        startFallback();
      }
    } else {
      startFallback();
    }
    syncControls();
    afterMove();
  }

  function onFallbackMsg(d) {
    if (d.type === 'bestmove') {
      onBestMove({
        id: d.id, move: d.move, scoreCp: d.scoreCp, scoreMate: d.scoreMate,
        depth: d.depth, nodes: d.nodes, fallback: true,
      });
    } else if (d.type === 'error') {
      if (d.id === state.reqId) { state.thinking = false; updatePanel(); }
    }
  }

  function startEngine() {
    try {
      engine.status = 'loading';
      var w = new Worker('engine/worker.js');
      var spawnedAt = Date.now();
      w.onmessage = function (e) {
        if (w !== engine.worker) return;
        onEngineMsg(e.data || {});
      };
      w.onerror = function (ev) {
        if (w !== engine.worker) return;
        // 启动瞬间的偶发失败（如 service worker 激活竞态）：销毁后重试，最多 3 次
        w.terminate();
        engine.worker = null;
        engine.ready = false;
        if (engine.retries < 3) {
          engine.retries++;
          engine.progress = '启动重试 ' + engine.retries + '/3…';
          updatePanel();
          setTimeout(function () { startEngine(); }, 700);
          return;
        }
        engine.status = 'error';
        engine.progress = 'Worker 加载失败: ' + ((ev && ev.message) || '');
        updatePanel();
        startFallback();
        afterMove();
      };
      var mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
      var maxT = mobile ? 2 : 4;
      var threads = Math.max(1, Math.min(maxT, (navigator.hardwareConcurrency || 4) - 1));
      w.postMessage({
        type: 'init',
        jsUrl: new URL('engine/pikafish/pikafish.js', location.href).href,
        wasmUrl: new URL('engine/pikafish/pikafish.wasm', location.href).href,
        netUrl: new URL('engine/pikafish/xiangqi-c07e94a5c7cb.nnue', location.href).href,
        threads: threads,
        hashMb: mobile ? 64 : 128,
      });
      engine.worker = w;
      void spawnedAt;
    } catch (err) {
      engine.status = 'error';
      engine.progress = String(err);
    }
    updatePanel();
  }

  function noCoiReason() {
    var ua = navigator.userAgent || '';
    if (location.protocol === 'file:') {
      return '不能直接双击本地文件打开（file://），请通过 https 网址访问。';
    }
    if (/MicroMessenger|QQ\//i.test(ua)) {
      return '当前是在微信/QQ 内置浏览器里：请点右上角「…」选择「在浏览器打开」。';
    }
    if (!('serviceWorker' in navigator)) {
      return '当前浏览器不支持或禁用了 Service Worker（无痕/隐私模式、老旧浏览器常见），请换 Chrome、Edge 或系统浏览器打开。';
    }
    return '正在启用跨源隔离（首次访问会自动刷新一次，请稍等）。若一直停在这里：请关闭无痕模式、换用 Chrome / Edge / Safari 16.4+，或点下方「重新加载引擎」。';
  }

  function onEngineMsg(d) {
    if (d.type === 'net-progress') {
      engine.progress = d.cached ? '读取本地缓存' : (d.total ? Math.min(99, Math.floor(d.loaded * 100 / d.total)) + '%' : Math.floor(d.loaded / 1048576) + 'MB');
      updatePanel();
    } else if (d.type === 'ready') {
      engine.ready = true;
      engine.status = 'ready';
      engine.threads = d.threads || 0;
      updatePanel();
      afterMove();
    } else if (d.type === 'bestmove') {
      onBestMove(d);
    } else if (d.type === 'error') {
      if (d.id) {
        if (d.id === state.reqId) { state.thinking = false; updatePanel(); }
      } else {
        engine.status = 'error';
        engine.ready = false;
        engine.progress = d.message || '';
        startFallback();
        updatePanel();
        afterMove();
      }
    }
  }

  function requestEngine() {
    state.suggestion = null;
    var isMaster = state.level === 'master';
    if (isMaster) {
      if (engine.ready) {
        var id = ++state.reqId;
        state.thinking = true;
        updatePanel();
        render();
        engine.worker.postMessage({
          type: 'analyze', id: id,
          fen: X.boardToFen(state.board, state.turn),
          movetime: state.thinkMs,
        });
        return;
      }
      if (engine.status === 'loading' || engine.status === 'init') {
        state.thinking = true;
        updatePanel();
        return; // Pikafish ready 后 afterMove() 会再次触发
      }
      // 大师但 Pikafish 不可用（no-coi / error）→ 内置引擎全强度兜底
    }
    var lv = LEVELS[state.level] || LEVELS.medium;
    if (startFallback()) {
      var fid = ++state.reqId;
      state.thinking = true;
      updatePanel();
      render();
      engine.fallback.postMessage({
        type: 'analyze', id: fid,
        board: Array.from(state.board),
        side: state.turn,
        movetime: state.thinkMs,
        depthLimit: isMaster ? 0 : lv.depthLimit,
        randomPct: isMaster ? 0 : lv.randomPct,
      });
      return;
    }
    state.thinking = false;
    updatePanel();
  }

  function onBestMove(d) {
    if (d.id !== state.reqId) return;
    state.thinking = false;
    var from = X.uciToSquare(d.move.slice(0, 2));
    var to = X.uciToSquare(d.move.slice(2, 4));
    if (from < 0 || to < 0) { updatePanel(); return; }
    var side = state.turn;
    if (state.mode === 'practice' && side !== state.mySide) {
      applyMove(from, to);
      return;
    }
    state.suggestion = {
      from: from, to: to, move: d.move,
      scoreCp: d.scoreCp, scoreMate: d.scoreMate, depth: d.depth, nodes: d.nodes,
      fallback: !!d.fallback, random: !!d.random, level: state.level,
    };
    updatePanel();
    render();
  }

  // ---------- 对局流程 ----------
  function recomputeLegal() {
    state.legal = X.legalMoves(state.board, state.turn);
  }

  function rebuildFromHistory() {
    var b = X.initialBoard();
    var rep = {};
    var turn = RED;
    rep[X.positionKey(b, turn)] = 1;
    for (var i = 0; i < state.history.length; i++) {
      var h = state.history[i];
      b = X.makeMove(b, h.from, h.to);
      turn = X.opponent(turn);
      var k = X.positionKey(b, turn);
      rep[k] = (rep[k] || 0) + 1;
    }
    state.board = b;
    state.turn = turn;
    state.repetitions = rep;
    recomputeLegal();
  }

  function applyMove(from, to) {
    var p = state.board[from];
    if (!p || X.colorOf(p) !== state.turn) return false;
    var mover = state.turn;
    state.board = X.makeMove(state.board, from, to);
    state.history.push({ from: from, to: to });
    state.turn = X.opponent(state.turn);
    state.selected = -1;
    recomputeLegal();
    var key = X.positionKey(state.board, state.turn);
    state.repetitions[key] = (state.repetitions[key] || 0) + 1;
    if (state.legal.length === 0) {
      var checked = X.inCheck(state.board, state.turn);
      state.gameOver = mover === RED ? 'red' : 'black';
      state.gameOverText = sideName(mover) + '胜（' + (checked ? '将死' : '困毙') + '）';
    } else if (state.repetitions[key] >= 3) {
      state.gameOver = 'draw';
      state.gameOverText = '和棋（三次重复局面）';
    }
    afterMove();
    return true;
  }

  function afterMove() {
    state.suggestion = null;
    state.thinking = false;
    state.reqId++;
    recomputeLegal();
    render();
    updatePanel();
    if (state.gameOver) return;
    var side = state.turn;
    var enginePlays = state.mode === 'practice' && side !== state.mySide;
    var wantHint = side === state.mySide;
    if (enginePlays || wantHint) requestEngine();
  }

  function undo() {
    if (!state.history.length) return;
    state.gameOver = '';
    state.history.pop();
    rebuildFromHistory();
    // 人机模式撤到轮到我方为止（把引擎的应手一并撤掉）
    if (state.mode === 'practice' && state.turn !== state.mySide && state.history.length) {
      state.history.pop();
      rebuildFromHistory();
    }
    state.selected = -1;
    afterMove();
  }

  function newGame() {
    state.board = X.initialBoard();
    state.turn = RED;
    state.history = [];
    state.selected = -1;
    state.gameOver = '';
    state.repetitions = {};
    state.repetitions[X.positionKey(state.board, state.turn)] = 1;
    afterMove();
  }

  function requestHint() {
    if (state.gameOver || state.thinking) return;
    if (state.mode === 'practice' && state.turn !== state.mySide) return;
    requestEngine();
  }

  // ---------- 棋盘绘制 ----------
  var canvas = $('board');
  var ctx = canvas.getContext('2d');
  var W = 0, H = 0, padX = 0, padY = 0, cell = 0, dpr = 1;

  function layout() {
    var rect = canvas.parentElement.getBoundingClientRect();
    var w = Math.max(180, Math.floor(rect.width));
    var h = Math.max(200, Math.floor(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    W = w; H = h;
    padX = Math.round(W * 0.065);
    cell = (W - 2 * padX) / 8;
    padY = Math.round((H - 9 * cell) / 2);
    render();
  }

  function px(c) { return padX + c * cell; }
  function py(r) { return padY + r * cell; }

  function drawBoardBase() {
    var g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#eccd9d');
    g.addColorStop(0.5, '#e0b77c');
    g.addColorStop(1, '#d2a260');
    ctx.beginPath();
    var rr = 10;
    ctx.moveTo(rr, 0); ctx.arcTo(W, 0, W, H, rr); ctx.arcTo(W, H, 0, H, rr);
    ctx.arcTo(0, H, 0, 0, rr); ctx.arcTo(0, 0, W, 0, rr); ctx.closePath();
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(90,60,30,.35)'; ctx.lineWidth = 1; ctx.stroke();

    ctx.strokeStyle = 'rgba(72,46,20,.85)';
    ctx.lineWidth = Math.max(1, cell / 26);
    ctx.beginPath();
    for (var r = 0; r < 10; r++) { ctx.moveTo(px(0), py(r)); ctx.lineTo(px(8), py(r)); }
    for (var c = 0; c < 9; c++) {
      if (c === 0 || c === 8) { ctx.moveTo(px(c), py(0)); ctx.lineTo(px(c), py(9)); }
      else {
        ctx.moveTo(px(c), py(0)); ctx.lineTo(px(c), py(4));
        ctx.moveTo(px(c), py(5)); ctx.lineTo(px(c), py(9));
      }
    }
    // 九宫斜线
    ctx.moveTo(px(3), py(0)); ctx.lineTo(px(5), py(2)); ctx.moveTo(px(5), py(0)); ctx.lineTo(px(3), py(2));
    ctx.moveTo(px(3), py(7)); ctx.lineTo(px(5), py(9)); ctx.moveTo(px(5), py(7)); ctx.lineTo(px(3), py(9));
    ctx.stroke();
    // 外框加粗
    ctx.lineWidth = Math.max(1.5, cell / 18);
    ctx.strokeRect(px(0) - cell * 0.10, py(0) - cell * 0.10, cell * 8 + cell * 0.20, cell * 9 + cell * 0.20);

    // 楚河汉界
    ctx.fillStyle = 'rgba(90,60,30,.55)';
    ctx.font = '600 ' + Math.round(cell * 0.46) + 'px "KaiTi","STKaiti","SimSun",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('楚  河', px(1.8), (py(4) + py(5)) / 2);
    ctx.fillText('汉  界', px(6.2), (py(4) + py(5)) / 2);
  }

  function drawPiece(r, c, p, alpha) {
    var x = px(c), y = py(r);
    var rad = cell * 0.44;
    var isRed = X.colorOf(p) === RED;
    ctx.save();
    ctx.globalAlpha = alpha == null ? 1 : alpha;
    ctx.shadowColor = 'rgba(0,0,0,.35)';
    ctx.shadowBlur = rad * 0.25;
    ctx.shadowOffsetY = rad * 0.12;
    var gr = ctx.createRadialGradient(x - rad * 0.3, y - rad * 0.3, rad * 0.15, x, y, rad);
    gr.addColorStop(0, '#fff8e8');
    gr.addColorStop(0.75, '#f3e2c2');
    gr.addColorStop(1, '#dcc49a');
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fillStyle = gr; ctx.fill();
    ctx.restore();

    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.strokeStyle = isRed ? '#b2352a' : '#2b2b2b';
    ctx.lineWidth = Math.max(1.2, cell * 0.045);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, rad * 0.82, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, cell * 0.02);
    ctx.stroke();

    ctx.fillStyle = isRed ? '#b2352a' : '#1f1f1f';
    ctx.font = '700 ' + Math.round(cell * 0.52) + 'px "KaiTi","STKaiti","SimSun","Microsoft YaHei",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(X.PIECE_CHARS[isRed ? 'red' : 'black'][X.typeOf(p)], x, y + cell * 0.03);
  }

  // 执黑时棋盘旋转 180°，保证自己的棋子永远在棋盘下方
  function flipped() { return state.mySide === BLACK; }
  function vRow(r) { return flipped() ? 9 - r : r; }
  function vCol(c) { return flipped() ? 8 - c : c; }

  function render() {
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawBoardBase();

    // 上一步起止标记
    var last = state.history[state.history.length - 1];
    if (last != null) {
      ctx.strokeStyle = 'rgba(63,140,255,.75)';
      ctx.lineWidth = Math.max(1.5, cell * 0.05);
      var pts = [last.from, last.to];
      for (var i = 0; i < 2; i++) {
        var r = vRow(X.rowOf(pts[i])), c = vCol(X.colOf(pts[i]));
        ctx.strokeRect(px(c) - cell * 0.44, py(r) - cell * 0.44, cell * 0.88, cell * 0.88);
      }
    }

    // 棋子
    for (var sq = 0; sq < 90; sq++) {
      var p = state.board[sq];
      if (p) drawPiece(vRow(X.rowOf(sq)), vCol(X.colOf(sq)), p, 1);
    }

    // 选中高亮 + 合法目标
    if (state.selected >= 0) {
      var sr = vRow(X.rowOf(state.selected)), sc = vCol(X.colOf(state.selected));
      ctx.beginPath(); ctx.arc(px(sc), py(sr), cell * 0.48, 0, Math.PI * 2);
      ctx.strokeStyle = '#e8a020'; ctx.lineWidth = Math.max(2, cell * 0.07); ctx.stroke();
      for (var k = 0; k < state.legal.length; k += 2) {
        if (state.legal[k] !== state.selected) continue;
        var t = state.legal[k + 1];
        var tr = vRow(X.rowOf(t)), tc = vCol(X.colOf(t));
        if (state.board[t]) {
          ctx.beginPath(); ctx.arc(px(tc), py(tr), cell * 0.47, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(30,140,255,.85)'; ctx.lineWidth = Math.max(2, cell * 0.06); ctx.stroke();
        } else {
          ctx.beginPath(); ctx.arc(px(tc), py(tr), cell * 0.13, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(30,140,255,.75)'; ctx.fill();
        }
      }
    }

    // 推荐着法箭头
    var s = state.suggestion;
    if (s && !state.gameOver) {
      var fx = px(vCol(X.colOf(s.from))), fy = py(vRow(X.rowOf(s.from)));
      var tx = px(vCol(X.colOf(s.to))), ty = py(vRow(X.rowOf(s.to)));
      ctx.strokeStyle = 'rgba(255,45,149,.92)';
      ctx.fillStyle = 'rgba(255,45,149,.92)';
      ctx.lineWidth = Math.max(3, cell * 0.11);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
      var ang = Math.atan2(ty - fy, tx - fx);
      var ah = cell * 0.30;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - ah * Math.cos(ang - 0.5), ty - ah * Math.sin(ang - 0.5));
      ctx.lineTo(tx - ah * Math.cos(ang + 0.5), ty - ah * Math.sin(ang + 0.5));
      ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(fx, fy, cell * 0.5, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(2.5, cell * 0.08); ctx.stroke();
      ctx.beginPath(); ctx.arc(tx, ty, cell * 0.5, 0, Math.PI * 2); ctx.stroke();
    }
  }

  // ---------- 交互 ----------
  function eventToSquare(e) {
    var rect = canvas.getBoundingClientRect();
    var x = e.clientX - rect.left, y = e.clientY - rect.top;
    var cv = Math.round((x - padX) / cell);
    var rv = Math.round((y - padY) / cell);
    if (rv < 0 || rv > 9 || cv < 0 || cv > 8) return -1;
    var dx = x - px(cv), dy = y - py(rv);
    if (dx * dx + dy * dy > Math.pow(cell * 0.55, 2)) return -1;
    // 视图坐标 → 棋盘坐标（执黑旋转 180°）
    var r = flipped() ? 9 - rv : rv;
    var c = flipped() ? 8 - cv : cv;
    return X.idx(r, c);
  }

  function onBoardDown(e) {
    e.preventDefault();
    if (state.gameOver) return;
    var sq = eventToSquare(e);
    if (sq < 0) return;
    if (state.mode === 'practice' && state.turn !== state.mySide) return;
    if (state.selected >= 0) {
      for (var i = 0; i < state.legal.length; i += 2) {
        if (state.legal[i] === state.selected && state.legal[i + 1] === sq) {
          applyMove(state.selected, sq);
          return;
        }
      }
    }
    var p = state.board[sq];
    if (p && X.colorOf(p) === state.turn) {
      state.selected = sq;
      render();
      return;
    }
    state.selected = -1;
    render();
  }

  // ---------- 面板 ----------
  function pieceChar(p) {
    return X.PIECE_CHARS[X.colorOf(p) === RED ? 'red' : 'black'][X.typeOf(p)];
  }

  function formatScore(s) {
    if (s.scoreMate != null) {
      return s.scoreMate > 0 ? '杀棋（己方胜）' : '被杀（劣势）';
    }
    if (s.scoreCp != null) {
      var v = s.scoreCp / 100;
      return '评分 ' + (v > 0 ? '+' : '') + v.toFixed(2);
    }
    return '';
  }

  function scoreToRate(s) {
    if (s.scoreMate != null) return s.scoreMate > 0 ? 100 : 0;
    if (s.scoreCp == null) return 50;
    var v = 100 / (1 + Math.exp(-s.scoreCp / 400));
    return Math.max(1, Math.min(99, v));
  }

  function updatePanel() {
    var status = '';
    if (state.gameOver === 'draw') status = '和棋';
    else if (state.gameOver) status = state.gameOverText || (state.gameOver === 'red' ? '红方胜' : '黑方胜');
    else if (state.thinking) status = (state.mode === 'practice' && state.turn !== state.mySide) ? 'AI 正在思考…' : 'AI 正在分析…';
    else if (state.mode === 'practice') status = state.turn === state.mySide ? '轮到你（' + sideName(state.turn) + '）' : 'AI 回合（' + sideName(state.turn) + '）';
    else status = state.turn === state.mySide ? '轮到你（' + sideName(state.turn) + '）行棋' : '对方回合（' + sideName(state.turn) + '）· 记录对手着法';
    $('turnStatus').textContent = status;

    var mvEl = $('suggestMove'), reasonEl = $('suggestReason'), statsEl = $('suggestStats'), bar = $('winBar');
    if (state.gameOver) {
      mvEl.textContent = state.gameOver === 'draw' ? '和棋' : sideName(state.gameOver === 'red' ? RED : BLACK) + ' 获胜';
      reasonEl.textContent = '点击「新对局」再来一局';
      statsEl.textContent = '';
      bar.style.width = state.gameOver === 'red' ? '100%' : state.gameOver === 'black' ? '0%' : '50%';
    } else if (state.thinking) {
      mvEl.textContent = '思考中…';
      reasonEl.textContent = '正在搜索最佳着法';
      statsEl.textContent = '';
      bar.style.width = '0%';
    } else if (state.suggestion) {
      var s = state.suggestion;
      var p = state.board[s.from];
      var fromTxt = s.move.slice(0, 2).toUpperCase();
      var toTxt = s.move.slice(2, 4).toUpperCase();
      mvEl.textContent = (p ? pieceChar(p) + ' ' : '') + fromTxt + ' → ' + toTxt;
      bar.style.width = scoreToRate(s).toFixed(0) + '%';
      if (s.fallback) {
        var slv = LEVELS[s.level] || LEVELS.medium;
        if (s.level === 'master') reasonEl.textContent = '内置引擎 · 大师（无 Pikafish 环境，全强度）';
        else reasonEl.textContent = '内置引擎 · ' + slv.name + (s.random ? '（随机走子）' : '');
      } else {
        reasonEl.textContent = 'Pikafish 职业引擎推荐（大师）';
      }
      var parts = [];
      var sc = formatScore(s);
      if (sc) parts.push(sc);
      if (s.depth) parts.push('深度 ' + s.depth);
      if (s.nodes) parts.push('节点 ' + s.nodes);
      statsEl.textContent = parts.join(' · ');
    } else {
      mvEl.textContent = '—';
      reasonEl.textContent = state.mode === 'assist'
        ? (state.turn === state.mySide ? '点击棋子选择走法，或点「AI 提示」' : '等待对方落子（切到对方回合后自动推荐）')
        : '轮到你行棋';
      statsEl.textContent = '';
      bar.style.width = '0%';
    }

    $('modeHint').textContent = state.mode === 'assist'
      ? '辅助模式：照棋盘录入双方着法（点己方棋子→点落点），轮到你时自动用箭头标出推荐着法。'
      : '人机练习：你只走自己的颜色，AI 自动走另一方。';

    var lv = LEVELS[state.level] || LEVELS.medium;
    var poss = pikafishPossible();
    var isMaster = state.level === 'master';
    var eh = '引擎初始化中…';
    if (isMaster) {
      if (!poss) {
        eh = engine.fallback
          ? 'AI 棋力：大师（Pikafish 在当前浏览器不可用 —— 不支持多线程 WASM，常见于微信/QQ 内置浏览器；已用内置引擎全强度代替，约业余中上。想要职业级：用 Chrome / Edge / Safari 16.4+ 打开）。'
          : '引擎未启用：' + noCoiReason();
      } else if (engine.status === 'loading' || engine.status === 'init') {
        eh = '正在加载 Pikafish 职业引擎：棋力模型约 11MB，首次需下载（' + (engine.progress || '0%') + '），之后会被浏览器本地缓存。';
      } else if (engine.status === 'ready') {
        eh = 'AI 棋力：大师 · Pikafish 职业引擎已就绪（' + (engine.threads || 1) + ' 线程 · NNUE）；可在「AI 棋力」选其他档位放水。';
      } else if (engine.status === 'error' && engine.fallback) {
        eh = 'Pikafish 加载失败（' + (engine.progress || '未知错误') + '），已用内置引擎全强度代替（约业余中上；可换网络/浏览器重试）。';
      } else if (engine.status === 'error') {
        eh = '引擎加载失败：' + (engine.progress || '未知错误') + '（可点下方「重新加载引擎」重试，或换 Chrome/Edge/Safari 16.4+；网络不稳也会导致模型下载失败）';
      }
    } else {
      var desc = '内置引擎 · ' + lv.name + '（深度≤' + lv.depthLimit + (lv.randomPct > 0 ? '，' + lv.randomPct + '% 随机走子' : '') + '）';
      eh = 'AI 棋力：' + lv.name + ' —— ' + desc + '；选「大师」用 ' + (poss ? 'Pikafish 职业级' : '内置引擎全强度（Pikafish 在当前浏览器不可用）') + '。';
    }
    $('engineHint').textContent = eh;
    var retryBtn = $('btnEngineRetry');
    if (retryBtn) retryBtn.style.display = (isMaster && poss && engine.status === 'error' && !engine.fallback) ? '' : 'none';
  }

  function syncControls() {
    var mb = $('modeSeg').querySelectorAll('button');
    for (var i = 0; i < mb.length; i++) mb[i].classList.toggle('active', mb[i].getAttribute('data-mode') === state.mode);
    var sb = $('sideSeg').querySelectorAll('button');
    for (var j = 0; j < sb.length; j++) sb[j].classList.toggle('active', Number(sb[j].getAttribute('data-side')) === state.mySide);
    $('thinkSel').value = String(state.thinkMs);
    if ($('levelSel')) $('levelSel').value = state.level;
    updatePanel();
  }

  function wireEvents() {
    $('modeSeg').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      state.mode = btn.getAttribute('data-mode');
      saveSettings(); syncControls(); afterMove();
    });
    $('sideSeg').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      state.mySide = Number(btn.getAttribute('data-side'));
      saveSettings(); syncControls(); afterMove();
    });
    $('thinkSel').addEventListener('change', function (e) {
      state.thinkMs = Number(e.target.value);
      saveSettings();
    });
    if ($('levelSel')) {
      $('levelSel').addEventListener('change', function (e) {
        switchLevel(e.target.value);
      });
    }
    $('btnHint').addEventListener('click', requestHint);
    $('btnUndo').addEventListener('click', undo);
    $('btnNew').addEventListener('click', newGame);
    if ($('btnEngineRetry')) {
      $('btnEngineRetry').addEventListener('click', function () { location.reload(); });
    }
    canvas.addEventListener('pointerdown', onBoardDown);
    window.addEventListener('resize', layout);
    window.addEventListener('orientationchange', function () { setTimeout(layout, 160); });
  }

  // ---------- 启动 ----------
  loadSettings();
  wireEvents();
  syncControls();
  state.repetitions[X.positionKey(state.board, state.turn)] = 1;
  recomputeLegal();
  if (window.ResizeObserver) {
    new ResizeObserver(function () { layout(); }).observe(canvas.parentElement);
  }
  layout();
  updatePanel();
  boot();
  window.__xqState = state;
  window.__xqEngine = engine;
  // 首帧：若辅助模式且轮到己方，等引擎 ready 后 afterMove 里触发；这里先确保状态显示正确
  afterMove();
})();
