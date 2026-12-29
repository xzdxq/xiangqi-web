/* Pikafish 引擎 Worker：加载 WASM + 模型（IndexedDB 缓存），对外提供 UCI 分析与着法
 * 入: {type:'init', jsUrl, wasmUrl, netUrl, threads}
 *     {type:'analyze', id, fen, movetime}
 * 出: {type:'net-progress', loaded, total, cached}
 *     {type:'ready', threads}
 *     {type:'bestmove', id, move, scoreCp, scoreMate, depth, nodes}
 *     {type:'error', message, id?}
 */
let command = null;
let ready = false;
let searching = false;
let currentId = 0;
let pendingReq = null;
let curInfo = { cp: null, mate: null, depth: 0, nodes: 0 };
let maxThreads = 2;
const NET_DB = 'pikafish-net-cache';
// 该 Pikafish 构建的默认 EvalFile 名称（对应 11MB CC0 模型）
const NET_FS_NAME = '/xiangqi-c07e94a5c7cb.nnue';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(NET_DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('files'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction('files', 'readonly');
      const r = tx.objectStore('files').get(key);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => resolve(null);
    });
  } catch (e) { return null; }
}
async function idbPut(key, value) {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch (e) { /* 缓存失败不影响功能 */ }
}

async function fetchNetBytes(netUrl) {
  const cached = await idbGet('xiangqi-net-v2');
  if (cached && cached.byteLength > 1000000) {
    self.postMessage({ type: 'net-progress', loaded: cached.byteLength, total: cached.byteLength, cached: true });
    return cached;
  }
  const response = await fetch(netUrl);
  if (!response.ok) throw new Error('模型下载失败: ' + response.status);
  const total = Number(response.headers.get('content-length')) || 0;
  let bytes;
  if (!response.body) {
    bytes = await response.arrayBuffer();
    self.postMessage({ type: 'net-progress', loaded: bytes.byteLength, total: bytes.byteLength });
  } else {
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    let lastPost = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      const now = Date.now();
      if (now - lastPost > 120 || (total && loaded === total)) {
        lastPost = now;
        self.postMessage({ type: 'net-progress', loaded: loaded, total: total });
      }
    }
    bytes = new Uint8Array(loaded);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) { bytes.set(chunks[i], off); off += chunks[i].byteLength; }
  }
  idbPut('xiangqi-net-v2', bytes);
  return bytes;
}

function parseInfoLine(line) {
  if (line.indexOf('info ') !== 0) return;
  const dm = /\bdepth (\d+)/.exec(line);
  if (dm) curInfo.depth = Number(dm[1]);
  const nm = /\bnodes (\d+)/.exec(line);
  if (nm) curInfo.nodes = Number(nm[1]);
  const sm = /\bscore (cp|mate) (-?\d+)/.exec(line);
  if (sm) {
    if (sm[1] === 'cp') { curInfo.cp = Number(sm[2]); curInfo.mate = null; }
    else { curInfo.mate = Number(sm[2]); curInfo.cp = null; }
  }
}

function startSearch(req) {
  curInfo = { cp: null, mate: null, depth: 0, nodes: 0 };
  currentId = req.id;
  searching = true;
  command('position fen ' + req.fen);
  command('go movetime ' + Math.max(50, req.movetime | 0));
}

function onLine(raw) {
  const line = String(raw).trim();
  if (line === 'readyok') {
    if (!ready) {
      ready = true;
      self.postMessage({ type: 'ready', threads: maxThreads });
    }
    return;
  }
  parseInfoLine(line);
  if (line.indexOf('bestmove') === 0) {
    const mv = line.split(/\s+/)[1] || '';
    const finishedId = currentId;
    const info = curInfo;
    if (pendingReq) {
      const next = pendingReq;
      pendingReq = null;
      startSearch(next);
    } else {
      searching = false;
    }
    if (finishedId > 0 && mv && mv !== '(none)') {
      self.postMessage({
        type: 'bestmove', id: finishedId, move: mv,
        scoreCp: info.cp, scoreMate: info.mate, depth: info.depth, nodes: info.nodes
      });
    }
  }
}

async function initEngine(msg) {
  try {
    const netPromise = fetchNetBytes(msg.netUrl);
    importScripts(msg.jsUrl);
    const factory = self.Pikafish;
    if (typeof factory !== 'function') throw new Error('pikafish.js 加载失败');
    const module = await factory({
      locateFile: (file) => (file.slice(-5) === '.wasm' ? msg.wasmUrl : file),
      mainScriptUrlOrBlob: msg.jsUrl,
      print: (line) => onLine(line),
      printErr: () => {}
    });
    const net = await netPromise;
    module.FS.writeFile(NET_FS_NAME, net);
    const initialize = module.cwrap('pikafish_initialize', null, []);
    command = module.cwrap('pikafish_command', null, ['string']);
    initialize();
    maxThreads = Math.max(1, Math.min(msg.threads || 2, 8));
    command('uci');
    command('setoption name Threads value ' + maxThreads);
    command('setoption name Hash value ' + (msg.hashMb || 128));
    command('isready');
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}

self.addEventListener('message', (event) => {
  const message = event.data;
  if (!message) return;
  if (message.type === 'init') { initEngine(message); return; }
  if (message.type === 'analyze') {
    if (!ready) {
      self.postMessage({ type: 'error', id: message.id, message: '引擎尚未就绪' });
      return;
    }
    if (searching) {
      pendingReq = message;
      command('stop');
    } else {
      startSearch(message);
    }
  }
});
