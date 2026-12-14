/**
 * 婚礼执行总控 · 本地发布服务
 * ---------------------------------------------------------------
 * 零依赖，只用 Node 内置模块。双击 start.bat 即可启动。
 * 作用：
 *   1. 托管页面，手机连同一 WiFi 就能打开
 *   2. 管理页点「一键发布」→ 直接把内容写回 data.js
 * 不引入数据库，数据仍然只有 data.js 一个文件。
 */
'use strict';

var http = require('http');
var fs = require('fs');
var path = require('path');
var os = require('os');

var ROOT = __dirname;
var DATA_FILE = path.join(ROOT, 'data.js');
var BACKUP_DIR = path.join(ROOT, 'backups');
var KEEP_BACKUPS = 10;
var PORT = parseInt(process.env.PORT, 10) || 8080;

var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.ico': 'image/x-icon'
};

// 相册素材：只收这些类型，单个文件上限 24MB（Cloudflare 单文件上限 25MB）
var MEDIA_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.mov', '.m4v'];
var MEDIA_MAX = 24 * 1024 * 1024;

// 每次写盘后更新，前端靠它判断「别人已经发布了新内容」
var stamp = Date.now();

function send(res, code, body, type) {
  res.writeHead(code, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function json(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

/** 从 data.js 里取出管理密码，用于发布校验
 *  兼容三种写法：password: 'x' / "password": "x" / password: "x"
 */
function readPassword() {
  try {
    var txt = fs.readFileSync(DATA_FILE, 'utf8');
    var m = txt.match(/['"]?password['"]?\s*:\s*(?:"([^"]*)"|'([^']*)')/);
    if (!m) return '';
    return m[1] !== undefined ? m[1] : m[2];
  } catch (e) {
    return '';
  }
}

function buildDataJs(data) {
  var payload = {
    version: parseInt(data.version, 10) || 1,
    coupleName: String(data.coupleName || ''),
    date: String(data.date || ''),
    location: String(data.location || ''),
    address: String(data.address || ''),
    password: String(data.password || ''),
    boardLeadHours: (function () {
      var v = parseInt(data.boardLeadHours, 10);
      return (isNaN(v) || v < 0) ? 72 : Math.min(720, v);
    })(),
    flow: Array.isArray(data.flow) ? data.flow : [],
    people: Array.isArray(data.people) ? data.people : [],
    album: Array.isArray(data.album) ? data.album.map(function (a) {
      return {
        type: a && a.type === 'video' ? 'video' : 'image',
        src: String((a && a.src) || ''),
        caption: String((a && a.caption) || ''),
        poster: String((a && a.poster) || '')
      };
    }).filter(function (a) { return a.src; }) : []
  };
  return '/**\n' +
    ' * 婚礼数据 · 唯一发布基线\n' +
    ' * 由本地服务自动写入，最后更新 ' + new Date().toLocaleString('zh-CN') + '\n' +
    ' * 注意：password 为明文，仅用于防误触。\n' +
    ' */\n' +
    'window.WEDDING_DATA = ' + JSON.stringify(payload, null, 2) + ';\n';
}

/** 写盘前先留一份旧版：发布错了还能捞回来，只留最近 10 份 */
function backupData() {
  try {
    if (!fs.existsSync(DATA_FILE)) return null;
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR);

    var d = new Date();
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    var base = 'data-' + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) +
      '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) +
      '-' + ('00' + d.getMilliseconds()).slice(-3);

    // 同一毫秒/同一秒内连发也不会互相覆盖
    var name = base + '.js';
    var seq = 1;
    while (fs.existsSync(path.join(BACKUP_DIR, name))) {
      name = base + '-' + (seq++) + '.js';
    }

    fs.copyFileSync(DATA_FILE, path.join(BACKUP_DIR, name));

    var olds = fs.readdirSync(BACKUP_DIR)
      .filter(function (f) { return /^data-\d{8}-\d{6}-\d{3}(-\d+)?\.js$/.test(f); })
      .sort();
    while (olds.length > KEEP_BACKUPS) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, olds.shift())); } catch (e) { /* ignore */ }
    }
    return name;
  } catch (e) {
    console.error('[备份] 失败：' + e.message);
    return null;
  }
}

function serveStatic(req, res, pathname) {
  var rel = pathname === '/' ? '/index.html' : pathname;

  // 备份目录不对外，只留在本机磁盘上
  if (/^\/?backups(\/|$)/i.test(rel)) {
    send(res, 403, 'Forbidden');
    return;
  }

  var filePath = path.join(ROOT, path.normalize(rel).replace(/^([/\\])+/, ''));

  // 禁止跳出根目录
  if (filePath.indexOf(ROOT) !== 0) {
    send(res, 403, 'Forbidden');
    return;
  }

  fs.stat(filePath, function (err, st) {
    if (err || !st.isFile()) {
      send(res, 404, 'Not Found');
      return;
    }
    var ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

function handlePublish(req, res) {
  var chunks = [];
  var size = 0;

  req.on('data', function (c) {
    size += c.length;
    if (size > 512 * 1024) { req.destroy(); return; }
    chunks.push(c);
  });

  req.on('end', function () {
    var body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (e) {
      json(res, 400, { ok: false, error: '数据格式错误' });
      return;
    }

    var expected = readPassword();
    if (!expected || body.password !== expected) {
      json(res, 403, { ok: false, error: '密码不正确，无法发布' });
      return;
    }

    try {
      var bak = backupData();
      fs.writeFileSync(DATA_FILE, buildDataJs(body.data || {}), 'utf8');
      stamp = Date.now();
      json(res, 200, { ok: true, stamp: stamp, backup: bak });
      console.log('[发布] ' + new Date().toLocaleTimeString('zh-CN') + ' 已写入 data.js' +
        (bak ? '（旧版已备份：backups/' + bak + '）' : ''));
    } catch (e) {
      json(res, 500, { ok: false, error: '写入失败：' + e.message });
    }
  });
}

/** 相册素材上传：原始二进制写盘，文件名由服务端生成，不信任客户端路径 */
function handleUpload(req, res, parsed) {
  var dir = path.join(ROOT, 'assets', 'album');
  var ext = path.extname(String(parsed.searchParams.get('name') || '')).toLowerCase();

  if (MEDIA_EXT.indexOf(ext) === -1) {
    json(res, 400, { ok: false, error: '只支持图片（jpg/png/webp/gif）和视频（mp4/webm/mov）' });
    return;
  }

  var chunks = [], size = 0, aborted = false;

  req.on('data', function (c) {
    if (aborted) return;
    size += c.length;
    if (size > MEDIA_MAX) {
      aborted = true;
      json(res, 413, { ok: false, error: '文件超过 24MB，请先压缩或改用外链' });
      req.destroy();
      return;
    }
    chunks.push(c);
  });

  req.on('end', function () {
    if (aborted) return;
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      var name = 'm' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + ext;
      fs.writeFileSync(path.join(dir, name), Buffer.concat(chunks));
      json(res, 200, { ok: true, src: 'assets/album/' + name, bytes: size });
      console.log('[上传] assets/album/' + name + '（' + Math.round(size / 1024) + ' KB）');
    } catch (e) {
      json(res, 500, { ok: false, error: '写入失败：' + e.message });
    }
  });
}

var server = http.createServer(function (req, res) {
  var parsed = new URL(req.url, 'http://localhost');
  var pathname = decodeURIComponent(parsed.pathname);

  if (pathname === '/api/ping') {
    json(res, 200, { ok: true, stamp: stamp });
    return;
  }
  if (pathname === '/api/stamp') {
    json(res, 200, { stamp: stamp });
    return;
  }
  if (pathname === '/api/publish' && req.method === 'POST') {
    handlePublish(req, res);
    return;
  }
  if (pathname === '/api/upload' && req.method === 'POST') {
    handleUpload(req, res, parsed);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'Method Not Allowed');
    return;
  }
  serveStatic(req, res, pathname);
});

server.on('error', function (e) {
  if (e.code === 'EADDRINUSE') {
    console.error('\n端口 ' + PORT + ' 已被占用，换一个：set PORT=8081 && node server.js\n');
  } else {
    console.error('\n启动失败：' + e.message + '\n');
  }
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', function () {
  var lines = [];
  var nets = os.networkInterfaces();
  Object.keys(nets).forEach(function (name) {
    nets[name].forEach(function (net) {
      if (net.family === 'IPv4' && !net.internal) lines.push(net.address);
    });
  });

  console.log('');
  console.log('  婚礼执行总控已启动');
  console.log('  ------------------------------');
  console.log('  本机打开：  http://localhost:' + PORT);
  lines.forEach(function (ip) {
    console.log('  手机打开：  http://' + ip + ':' + PORT + '   （需同一个 WiFi）');
  });
  console.log('  执行看板：  http://localhost:' + PORT + '/#board');
  console.log('  ------------------------------');
  console.log('  管理页点「一键发布」会直接写入 data.js');
  console.log('  关闭这个窗口即停止服务');
  console.log('');
});
