/**
 * 婚礼执行总控 · 逻辑层
 * 原生 JS，无构建、无外部依赖，双击 index.html 即可运行。
 */
(function () {
  'use strict';

  var DRAFT_KEY = 'wedding.draft.v1';
  var state = null;        // 当前生效数据（基线 + 本机草稿）
  var unlocked = false;    // 管理页是否已解锁
  var timer = null;        // 倒计时定时器
  var boardTimer = null;   // 看板刷新定时器
  var toastTimer = null;
  var apiReady = false;    // 本地发布服务是否可用
  var lastStamp = null;    // 服务端最近一次发布的时间戳
  var pollTimer = null;    // 多端同步轮询
  var lbIdx = 0;           // 灯箱当前序号
  var baseSnapshot = '';   // 基线内容指纹，用于判断「有没有未发布的改动」
  var viewName = 'pass';   // 当前视图，决定发布后要不要自动刷新
  var adminTabPinned = false; // 管理入口是否已显形

  function $(id) { return document.getElementById(id); }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  /* 解析 'YYYY-MM-DDTHH:mm'，无效返回 null */
  function parseDate(v) {
    if (!v) return null;
    var d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtDateTime(d) {
    if (!d) return '时间待定';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fmtDay(d) {
    if (!d) return '日期待定';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2000);
  }

  /* ---------------- 数据层 ---------------- */

  /* 相册数据清洗：只留下有 src 的项，字段统一成字符串 */
  function normAlbum(src) {
    var out = [];
    if (!Array.isArray(src)) return out;
    for (var i = 0; i < src.length; i++) {
      var a = src[i] || {};
      if (!a.src) continue;
      out.push({
        type: a.type === 'video' ? 'video' : 'image',
        src: String(a.src),
        caption: String(a.caption || ''),
        poster: String(a.poster || '')
      });
    }
    return out;
  }

  /* 补齐字段默认值，避免脏数据把渲染打挂 */
  function fillDefaults(o) {
    if (!Array.isArray(o.flow)) o.flow = [];
    if (!Array.isArray(o.people)) o.people = [];
    o.album = normAlbum(o.album);
    if (typeof o.coupleName !== 'string') o.coupleName = '';
    if (typeof o.location !== 'string') o.location = '';
    if (typeof o.address !== 'string') o.address = '';
    if (typeof o.password !== 'string') o.password = '';
    if (typeof o.boardLeadHours !== 'number' || !isFinite(o.boardLeadHours) || o.boardLeadHours < 0) {
      o.boardLeadHours = 72;   // 默认提前 3 天开放现场页
    }
    if (!parseDate(o.date)) o.date = '';
    return o;
  }

  /* 只比较业务字段，version 不参与（它是发布机制，不是内容） */
  function payloadOf(s) {
    return JSON.stringify({
      coupleName: s.coupleName,
      date: s.date,
      location: s.location,
      address: s.address,
      password: s.password,
      boardLeadHours: s.boardLeadHours,
      flow: s.flow,
      people: s.people,
      album: s.album
    });
  }

  function loadState() {
    var base = (window.WEDDING_DATA && typeof window.WEDDING_DATA === 'object')
      ? window.WEDDING_DATA : {};
    var draft = null;
    try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { draft = null; }

    if (draft && draft.data && draft.version === base.version) {
      state = Object.assign({}, base, draft.data);
      state.version = base.version;
    } else {
      // 基线版本变了或没有有效草稿 → 用基线，并清理过期草稿
      state = clone(base);
      if (draft) localStorage.removeItem(DRAFT_KEY);
    }

    fillDefaults(state);
    baseSnapshot = payloadOf(fillDefaults(clone(base)));
  }

  function saveDraft() {
    var payload = {
      coupleName: state.coupleName,
      date: state.date,
      location: state.location,
      address: state.address,
      password: state.password,
      boardLeadHours: state.boardLeadHours,
      flow: state.flow,
      people: state.people,
      album: state.album
    };
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ version: state.version, data: payload }));
    } catch (e) {
      toast('本机存储失败，改动仅在当前页面生效');
    }
    updateDirty();
  }

  /* 改动是否还没发布：导航红点 + 管理页提示条 */
  function updateDirty() {
    var dirty = !!baseSnapshot && payloadOf(state) !== baseSnapshot;

    var tab = document.querySelector('.tab[data-view="admin"]');
    if (tab) tab.classList.toggle('has-dirty', dirty);

    var tip = $('dirty-tip');
    if (tip) tip.classList.toggle('is-hidden', !dirty);
  }

  /* ---------------- 本地发布服务 ---------------- */

  // 只在 http(s) 下探测；file:// 直接走导出降级，避免无谓的请求报错
  function detectApi() {
    var isHttp = location.protocol === 'http:' || location.protocol === 'https:';
    if (!isHttp) { setPublishState(false); return; }

    fetch('/api/ping', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        apiReady = !!(j && j.ok);
        lastStamp = j ? j.stamp : null;
        setPublishState(true);
        startPolling();
      })
      .catch(function () { setPublishState(false); });
  }

  function setPublishState(online) {
    var stateEl = $('pub-state');
    var hintEl = $('pub-hint');
    var btn = $('btn-publish');
    if (!stateEl || !hintEl || !btn) return;

    if (online) {
      stateEl.textContent = '已连接';
      stateEl.className = 'pub-state ok';
      hintEl.textContent = '点一下直接写入 data.js，别人刷新页面就能看到最新内容。';
      btn.textContent = '一键发布';
      btn.disabled = false;
    } else {
      stateEl.textContent = '未启动服务';
      stateEl.className = 'pub-state off';
      hintEl.textContent = '没连上本地服务。双击 start.bat 启动后刷新本页即可一键发布；现在只能导出文件手动覆盖。';
      btn.textContent = '一键发布（需启动服务）';
      btn.disabled = true;
    }
  }

  function publish() {
    if (!apiReady) { toast('请先双击 start.bat 启动本地服务'); return; }

    autoSortFlow();   // 发布前顺手把顺序理顺，发出去的一定是排好的

    var btn = $('btn-publish');
    var old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '发布中…';

    var payload = {
      password: state.password,
      data: {
        version: (parseInt(state.version, 10) || 1) + 1,
        coupleName: state.coupleName,
        date: state.date,
        location: state.location,
        address: state.address,
        password: state.password,
        boardLeadHours: state.boardLeadHours,
        flow: state.flow,
        people: state.people,
        album: state.album
      }
    };

    fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (r) {
        return r.json().then(function (j) { return { code: r.status, body: j }; });
      })
      .then(function (res) {
        btn.disabled = false;
        btn.textContent = old;
        if (res.body && res.body.ok) {
          lastStamp = res.body.stamp;
          state.version = payload.data.version;
          // 已落盘到基线，本机草稿完成使命
          localStorage.removeItem(DRAFT_KEY);
          baseSnapshot = payloadOf(state);   // 内容已同步，红点消失
          updateDirty();
          toast('已发布，其他人刷新即可看到');
        } else {
          toast((res.body && res.body.error) || '发布失败');
        }
      })
      .catch(function () {
        btn.disabled = false;
        btn.textContent = old;
        toast('连不上服务，确认 start.bat 还在运行');
      });
  }

  /* 别人发布后：现场页直接刷新；请柬页只弹提示条，不打断宾客阅读；管理页不打断编辑 */
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      if (!apiReady) return;
      fetch('/api/stamp', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || typeof j.stamp === 'undefined') return;
          if (lastStamp === null) { lastStamp = j.stamp; return; }
          if (j.stamp === lastStamp) return;
          lastStamp = j.stamp;

          if (unlocked) { toast('内容已被更新，退出管理页后生效'); return; }
          if (viewName === 'board') { location.reload(); return; }
          showUpdateBar();
        })
        .catch(function () {});
    }, 8000);
  }

  function showUpdateBar() {
    var bar = $('update-bar');
    if (bar) bar.classList.remove('is-hidden');
  }

  /* ---------------- 视图切换 ---------------- */

  function switchView(name) {
    viewName = name;
    var views = document.querySelectorAll('.view');
    for (var i = 0; i < views.length; i++) views[i].classList.add('is-hidden');

    var target = $('view-' + name);
    if (!target) return;
    target.classList.remove('is-hidden');
    target.classList.remove('fade-in');
    void target.offsetWidth;   // 强制重绘以重放动画
    target.classList.add('fade-in');

    var tabs = document.querySelectorAll('.tab');
    for (var j = 0; j < tabs.length; j++) {
      tabs[j].classList.toggle('is-active', tabs[j].getAttribute('data-view') === name);
    }

    clearInterval(timer);
    timer = null;
    clearInterval(boardTimer);
    boardTimer = null;

    if (name === 'pass') { renderPass(); }
    else if (name === 'board') {
      renderBoard();
      boardTimer = setInterval(renderBoard, 10000);
    } else if (name === 'admin') {
      renderAdminGuard();
    }

    window.scrollTo(0, 0);

    // 同步地址栏，刷新后停留在当前页（file:// 下可能被拦，忽略即可）
    try {
      if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    } catch (e) { /* ignore */ }
  }

  /* ---------------- 请柬页 ---------------- */

  function countdownCell(v, unit) {
    return '<div class="cd-cell"><div class="cd-num">' + pad(v) + '</div>' +
      '<div class="cd-unit">' + unit + '</div></div>';
  }

  function tick() {
    var box = $('p-countdown');
    var target = parseDate(state.date);
    if (!target) { box.innerHTML = '<span class="cd-done">日期待定</span>'; return; }

    var diff = target.getTime() - Date.now();
    if (diff <= 0) { box.innerHTML = '<span class="cd-done">今天就是婚礼日</span>'; return; }

    var s = Math.floor(diff / 1000);
    var days = Math.floor(s / 86400); s -= days * 86400;
    var hours = Math.floor(s / 3600); s -= hours * 3600;
    var mins = Math.floor(s / 60); s -= mins * 60;

    box.innerHTML = countdownCell(days, '天') + countdownCell(hours, '时') +
      countdownCell(mins, '分') + countdownCell(s, '秒');
  }

  function renderPass() {
    var d = parseDate(state.date);
    $('brand').textContent = state.coupleName || '婚礼';
    $('p-name').textContent = state.coupleName || '婚礼';
    $('p-date').textContent = fmtDay(d);
    $('p-time').textContent = fmtDateTime(d);
    $('p-loc').textContent = state.location || '地点待定';

    $('p-map').setAttribute('href', mapUrl(state.address || state.location));

    renderAlbum();
    tick();
    clearInterval(timer);
    timer = setInterval(tick, 1000);
  }

  /* ---------------- 甜蜜时刻 ---------------- */

  function isVideoIt(it) { return !!(it && it.type === 'video'); }

  function renderAlbum() {
    var box = $('p-album'), strip = $('p-album-strip');
    if (!box || !strip) return;

    var album = state.album || [];
    box.classList.toggle('is-hidden', !album.length);
    strip.textContent = '';
    if (!album.length) return;

    for (var i = 0; i < album.length; i++) {
      (function (idx) {
        var it = album[idx];
        var card = document.createElement('button');
        card.type = 'button';
        card.className = 'album-card';
        card.setAttribute('aria-label', it.caption || (isVideoIt(it) ? '播放视频' : '查看照片'));

        if (isVideoIt(it)) {
          card.classList.add('is-video');
          if (it.poster) {
            var p = document.createElement('img');
            p.src = it.poster; p.loading = 'lazy'; p.alt = '';
            card.appendChild(p);
          }
          var play = document.createElement('span');
          play.className = 'album-play';
          card.appendChild(play);
        } else {
          var img = document.createElement('img');
          img.src = it.src; img.loading = 'lazy'; img.alt = it.caption || '';
          card.appendChild(img);
        }

        if (it.caption) {
          var cap = document.createElement('span');
          cap.className = 'album-cap';
          cap.textContent = it.caption;
          card.appendChild(cap);
        }

        card.addEventListener('click', function () { openLightbox(idx); });
        strip.appendChild(card);
      })(i);
    }
  }

  function openLightbox(idx) {
    if (!state.album || !state.album.length) return;
    lbIdx = Math.max(0, Math.min(state.album.length - 1, idx));
    paintLightbox();
    $('lightbox').classList.remove('is-hidden');
    document.body.classList.add('lb-open');
  }

  function paintLightbox() {
    var it = state.album[lbIdx];
    if (!it) return;

    var stage = $('lb-stage');
    stage.textContent = '';

    if (isVideoIt(it)) {
      var v = document.createElement('video');
      v.src = it.src; v.controls = true; v.playsInline = true; v.autoplay = true;
      if (it.poster) v.poster = it.poster;
      stage.appendChild(v);
    } else {
      var img = document.createElement('img');
      img.src = it.src; img.alt = it.caption || '';
      stage.appendChild(img);
    }

    $('lb-caption').textContent = it.caption || '';
    $('lb-count').textContent = (lbIdx + 1) + ' / ' + state.album.length;
    $('lb-prev').style.visibility = lbIdx > 0 ? 'visible' : 'hidden';
    $('lb-next').style.visibility = lbIdx < state.album.length - 1 ? 'visible' : 'hidden';
  }

  function stepLightbox(d) {
    if (!state.album || !state.album.length) return;
    var next = lbIdx + d;
    if (next < 0 || next >= state.album.length) return;
    lbIdx = next;
    paintLightbox();
  }

  function closeLightbox() {
    var lb = $('lightbox');
    if (!lb || lb.classList.contains('is-hidden')) return;
    lb.classList.add('is-hidden');
    document.body.classList.remove('lb-open');
    $('lb-stage').textContent = '';   // 清空即停掉视频播放
  }

  /* 按地址关键词搜地图，不再硬编码坐标 */
  function mapUrl(addr) {
    var q = (addr || '').trim();
    if (!q) return '#';
    var ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/.test(ua)) {
      return 'https://maps.apple.com/?q=' + encodeURIComponent(q);
    }
    if (/Android/.test(ua)) {
      return 'https://uri.amap.com/search?keyword=' + encodeURIComponent(q) + '&callnative=1';
    }
    return 'https://www.amap.com/search?query=' + encodeURIComponent(q);
  }

  function copyText(text, okMsg) {
    if (!text) { toast('没有可复制的地址'); return; }
    var ok = okMsg || '地址已复制';
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var done = false;
      try { done = document.execCommand('copy'); } catch (e) { done = false; }
      document.body.removeChild(ta);
      toast(done ? ok : '复制失败，请长按地址手动选择');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast(ok);
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  /* ---------------- 执行看板 ---------------- */

  function minutesOf(hhmm) {
    var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    var h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }

  /* 把整条流程换算成「绝对分钟」，支持跨午夜（23:30 → 次日 01:00）。
     只有出现「晚上 → 凌晨」的大回退才判定跨天，避免乱序录入被误判成第二天。 */
  function buildAbsTimes(flow) {
    var out = [], dayAdd = 0, prev = null;
    for (var i = 0; i < flow.length; i++) {
      var mm = minutesOf(flow[i].time);
      if (mm === null) { out.push(null); continue; }
      if (prev !== null && mm + dayAdd * 1440 < prev) {
        var prevClock = prev % 1440;
        if (prevClock >= 18 * 60 && mm <= 6 * 60) dayAdd++;
      }
      var abs = mm + dayAdd * 1440;
      out.push(abs);
      prev = abs;
    }
    return out;
  }

  /* 当前时刻落在时间线的哪一天：
     有婚礼日期就以它为锚点算「今天差几天」，跨午夜、提前一天彩排都不会判错 */
  function nowAbsFor(absList) {
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();

    var wd = state ? parseDate(state.date) : null;
    if (wd) {
      var a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      var b = new Date(wd.getFullYear(), wd.getMonth(), wd.getDate());
      var dayDiff = Math.round((a - b) / 86400000);
      return nowMin + dayDiff * 1440;   // 婚礼前/后几天也能算出准确天数
    }

    // 没有婚礼日期时退化为「取最接近时间线的那一天」
    var vals = [];
    for (var i = 0; i < absList.length; i++) if (absList[i] !== null) vals.push(absList[i]);
    if (!vals.length) return nowMin;

    var mid = (Math.min.apply(null, vals) + Math.max.apply(null, vals)) / 2;
    var best = nowMin, bestD = Infinity;
    var cands = [nowMin - 1440, nowMin, nowMin + 1440];
    for (var c = 0; c < cands.length; c++) {
      var d = Math.abs(cands[c] - mid);
      if (d < bestD) { bestD = d; best = cands[c]; }
    }
    return best;
  }

  /* 进度按时间跨度算，不按环节个数——各环节时长差很多，数个数没意义 */
  function computeProgress(absList, nowAbs) {
    var times = [];
    for (var i = 0; i < absList.length; i++) if (absList[i] !== null) times.push(absList[i]);
    if (!times.length) return 0;
    var first = Math.min.apply(null, times);
    var last = Math.max.apply(null, times);
    if (nowAbs <= first) return 0;
    if (nowAbs >= last || last === first) return 100;
    var pct = Math.round(((nowAbs - first) / (last - first)) * 100);
    return Math.max(0, Math.min(100, pct));
  }

  /* 绝对分钟 → 显示时刻（跨天的标「次日」） */
  function labelAbs(abs) {
    if (abs === null) return '--:--';
    if (abs >= 1440) return '次日 ' + fmtHHMM(abs - 1440);
    return fmtHHMM(abs);
  }

  /* 把分钟差说成人话 */
  function fmtGap(mins) {
    if (mins < 0) mins = 0;
    if (mins >= 1440) {
      var d = Math.floor(mins / 1440);
      var rest = mins % 1440;
      return d + ' 天' + (rest >= 60 ? ' ' + fmtGap(rest) : '');
    }
    if (mins < 60) return mins + ' 分钟';
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    return m ? h + ' 小时 ' + m + ' 分钟' : h + ' 小时';
  }

  function fmtHHMM(mins) {
    return pad(Math.floor(mins / 60)) + ':' + pad(mins % 60);
  }

  /* 婚礼前的「未开放」状态：只放一个倒计时，不暴露流程和人名电话 */
  function soonCell(v, unit) {
    return '<div class="soon-cell"><span class="soon-num">' + pad(v) + '</span>' +
      '<span class="soon-unit">' + unit + '</span></div>';
  }

  function renderSoon(wd, leadH) {
    var s = Math.max(0, Math.floor((wd.getTime() - Date.now()) / 1000));
    var d = Math.floor(s / 86400); s -= d * 86400;
    var h = Math.floor(s / 3600); s -= h * 3600;
    var m = Math.floor(s / 60);

    $('b-soon-count').innerHTML = soonCell(d, '天') + soonCell(h, '时') + soonCell(m, '分');

    var open = new Date(wd.getTime() - leadH * 3600000);
    $('b-soon-note').textContent = '现场安排将于 ' + fmtDateTime(open) + ' 开放';
  }

  function renderBoard() {
    $('brand').textContent = state.coupleName || '婚礼';

    var now = new Date();
    $('b-clock').textContent = pad(now.getHours()) + ':' + pad(now.getMinutes());

    // 婚礼前先只放倒计时：提前发布也不会让人看到还没开始的流程
    var wd = parseDate(state.date);
    var leadH = Number(state.boardLeadHours);
    if (!isFinite(leadH) || leadH < 0) leadH = 72;
    var soon = !!(wd && leadH > 0 && Date.now() < wd.getTime() - leadH * 3600000);

    $('b-soon').classList.toggle('is-hidden', !soon);
    $('b-now-card').classList.toggle('is-hidden', soon);
    $('b-sos-card').classList.toggle('is-hidden', soon);

    if (soon) {
      renderSoon(wd, leadH);
      return;
    }

    var flow = state.flow || [];
    var abs = buildAbsTimes(flow);
    var nowAbs = nowAbsFor(abs);

    // 找出最后一个已到点的环节
    var curIdx = -1;
    for (var i = 0; i < flow.length; i++) {
      if (abs[i] !== null && abs[i] <= nowAbs) curIdx = i;
    }

    // 状态卡
    var nowEl = $('b-now'), nextEl = $('b-next'), countEl = $('b-count');

    // 最早 / 最晚环节
    var firstIdx = 0, firstAbs = null, lastAbs = null;
    for (var f = 0; f < flow.length; f++) {
      if (abs[f] === null) continue;
      if (firstAbs === null || abs[f] < firstAbs) { firstAbs = abs[f]; firstIdx = f; }
      if (lastAbs === null || abs[f] > lastAbs) lastAbs = abs[f];
    }

    countEl.textContent = (curIdx >= 0 ? curIdx + 1 : 0) + '/' + flow.length;

    if (!flow.length) {
      nowEl.textContent = '还没有安排';
      nextEl.textContent = '去管理页添加环节';
    } else if (curIdx < 0) {
      nowEl.textContent = '尚未开始';
      nextEl.textContent = (flow[firstIdx].task || '') +
        (firstAbs !== null ? ' · 还有 ' + fmtGap(firstAbs - nowAbs) : '');
    } else {
      nowEl.textContent = flow[curIdx].task || '进行中';
      var nxt = flow[curIdx + 1];
      if (nxt) {
        nextEl.textContent = '下一环节 ' + (nxt.time || '') + ' ' + (nxt.task || '') +
          (abs[curIdx + 1] !== null ? ' · 还有 ' + fmtGap(abs[curIdx + 1] - nowAbs) : '');
      } else {
        nextEl.textContent = '今天的环节都已开始';
      }
    }

    $('b-bar').style.width = computeProgress(abs, nowAbs) + '%';

    // 进度条两端的时刻（跨天会标「次日」）
    $('b-start').textContent = firstAbs !== null ? labelAbs(firstAbs) : '--:--';
    $('b-end').textContent = lastAbs !== null ? labelAbs(lastAbs) : '--:--';

    // 紧急联络
    var sos = $('b-sos');
    sos.textContent = '';
    var people = state.people || [];
    for (var p = 0; p < people.length; p++) {
      var person = people[p];
      var srow = document.createElement('div');
      srow.className = 'sos-row';

      var info = document.createElement('div');
      var nameEl = document.createElement('div');
      nameEl.className = 'sos-name';
      nameEl.textContent = person.name || '未命名';
      info.appendChild(nameEl);
      if (person.role) {
        var roleEl = document.createElement('div');
        roleEl.className = 'sos-role';
        roleEl.textContent = person.role;
        info.appendChild(roleEl);
      }
      srow.appendChild(info);

      if (person.phone) {
        var tel = document.createElement('a');
        tel.className = 'sos-tel';
        tel.setAttribute('href', 'tel:' + String(person.phone).replace(/[^\d+]/g, ''));
        tel.textContent = person.phone;
        srow.appendChild(tel);
      }
      sos.appendChild(srow);
    }
    if (!people.length) {
      var pEmpty = document.createElement('p');
      pEmpty.className = 'empty';
      pEmpty.textContent = '还没有联系人。';
      sos.appendChild(pEmpty);
    }
  }

  /* ---------------- 管理页 ---------------- */

  /* ---------------- 流程排序 ----------------
     跨午夜处理：流程里同时有「晚上(≥18:00)」和「凌晨(≤06:00)」的环节时，
     凌晨视为次日，排序键补 +1440，否则 01:30 会被排到 22:00 前面。 */
  function flowHasNight() {
    var evening = false, early = false;
    for (var i = 0; i < state.flow.length; i++) {
      var m = minutesOf(state.flow[i].time);
      if (m === null) continue;
      if (m >= 18 * 60) evening = true;
      if (m <= 6 * 60) early = true;
    }
    return evening && early;
  }

  function flowSortKey(mm, night) {
    if (mm === null) return 999999;          // 时间没填的排最后
    if (night && mm <= 6 * 60) return mm + 1440;
    return mm;
  }

  function flowIsSorted() {
    var night = flowHasNight();
    var prev = null;
    for (var i = 0; i < state.flow.length; i++) {
      var m = minutesOf(state.flow[i].time);
      if (m === null) continue;
      var key = flowSortKey(m, night);
      if (prev !== null && key < prev) return false;
      prev = key;
    }
    return true;
  }

  function sortFlow() {
    var night = flowHasNight();
    state.flow.sort(function (a, b) {
      return flowSortKey(minutesOf(a.time), night) - flowSortKey(minutesOf(b.time), night);
    });
  }

  /* 自动重排：只移动已有 DOM 节点，不重建输入框——打字不会丢光标、丢焦点。
     返回 true 表示确实重排过。 */
  function autoSortFlow() {
    var box = $('admin-flow');
    if (!box || state.flow.length < 2 || flowIsSorted()) return false;

    var nodes = [].slice.call(box.querySelectorAll('.edit-item'));
    if (nodes.length !== state.flow.length) { renderAdminPanel(); return false; }

    // 先把「节点 ↔ 数据对象」对应关系记下来（data-index 还是重排前的）
    var pairs = [];
    for (var k = 0; k < nodes.length; k++) {
      var inp = nodes[k].querySelector('input[data-list="flow"]');
      var oldIdx = inp ? parseInt(inp.getAttribute('data-index'), 10) : -1;
      pairs.push({ node: nodes[k], item: state.flow[oldIdx] });
    }

    sortFlow();

    pairs.sort(function (a, b) {
      return state.flow.indexOf(a.item) - state.flow.indexOf(b.item);
    });
    for (var n = 0; n < pairs.length; n++) box.appendChild(pairs[n].node);

    // 序号和 data-index 跟着新顺序走
    for (var p = 0; p < pairs.length; p++) {
      var seq = pairs[p].node.querySelector('.seq');
      if (seq) seq.textContent = String(p + 1);

      var fields = pairs[p].node.querySelectorAll('[data-index]');
      for (var f = 0; f < fields.length; f++) {
        fields[f].setAttribute('data-index', String(p));
      }
    }

    return true;
  }

  function renderAdminGuard() {
    if (unlocked) {
      // 进管理页先按时间理顺，旧数据也不用手动点排序
      if (!flowIsSorted()) {
        sortFlow();
        saveDraft();
        toast('流程已按时间排好');
      }
      $('admin-lock').classList.add('is-hidden');
      $('admin-panel').classList.remove('is-hidden');
      renderAdminPanel();
    } else {
      $('admin-lock').classList.remove('is-hidden');
      $('admin-panel').classList.add('is-hidden');
      setTimeout(function () { $('admin-pass').focus(); }, 60);
    }
  }

  function inputEl(value, cls, placeholder, list, index, field) {
    var el = document.createElement('input');
    el.type = 'text';
    el.value = value == null ? '' : String(value);
    if (cls) el.className = cls;
    el.placeholder = placeholder || '';
    el.setAttribute('data-list', list);
    el.setAttribute('data-index', String(index));
    el.setAttribute('data-field', field);
    return el;
  }

  function delBtn(list, index) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'del';
    b.textContent = '×';
    b.setAttribute('data-act', 'del');
    b.setAttribute('data-list', list);
    b.setAttribute('data-index', String(index));
    b.setAttribute('title', '删除');
    return b;
  }

  function renderAdminPanel() {
    $('f-name').value = state.coupleName || '';
    $('f-date').value = state.date || '';
    $('f-location').value = state.location || '';
    $('f-address').value = state.address || '';
    $('f-lead').value = String(state.boardLeadHours);
    $('f-password').value = '';

    // 流程
    var flowBox = $('admin-flow');
    flowBox.textContent = '';
    if (!state.flow.length) {
      var fe = document.createElement('p');
      fe.className = 'empty';
      fe.textContent = '还没有流程。';
      flowBox.appendChild(fe);
    }
    for (var i = 0; i < state.flow.length; i++) {
      var it = state.flow[i];
      var box = document.createElement('div');
      box.className = 'edit-item';

      var r1 = document.createElement('div');
      r1.className = 'row';

      var seq = document.createElement('span');
      seq.className = 'seq';
      seq.textContent = String(i + 1);
      r1.appendChild(seq);

      r1.appendChild(inputEl(it.time, 'w-time', '08:00', 'flow', i, 'time'));
      r1.appendChild(inputEl(it.task, '', '环节名称', 'flow', i, 'task'));
      r1.appendChild(delBtn('flow', i));
      box.appendChild(r1);

      var r2 = document.createElement('div');
      r2.className = 'row';
      r2.appendChild(inputEl(it.person, '', '负责人', 'flow', i, 'person'));
      r2.appendChild(inputEl(it.role, 'w-role', '分工', 'flow', i, 'role'));
      box.appendChild(r2);

      var r3 = document.createElement('div');
      r3.className = 'row';
      r3.appendChild(inputEl(it.phone, '', '电话', 'flow', i, 'phone'));
      box.appendChild(r3);

      flowBox.appendChild(box);
    }

    // 人员
    var peopleBox = $('admin-people');
    peopleBox.textContent = '';
    if (!state.people.length) {
      var pe = document.createElement('p');
      pe.className = 'empty';
      pe.textContent = '还没有联系人。';
      peopleBox.appendChild(pe);
    }
    for (var j = 0; j < state.people.length; j++) {
      var p = state.people[j];
      var pbox = document.createElement('div');
      pbox.className = 'edit-item';

      var pr1 = document.createElement('div');
      pr1.className = 'row';
      pr1.appendChild(inputEl(p.name, '', '姓名', 'people', j, 'name'));
      pr1.appendChild(inputEl(p.role, 'w-role', '分工', 'people', j, 'role'));
      pr1.appendChild(delBtn('people', j));
      pbox.appendChild(pr1);

      var pr2 = document.createElement('div');
      pr2.className = 'row';
      pr2.appendChild(inputEl(p.phone, '', '电话', 'people', j, 'phone'));
      pbox.appendChild(pr2);

      peopleBox.appendChild(pbox);
    }

    renderAdminAlbum();
  }

  /* 管理页相册列表：缩略图 + 说明 + 上下移 + 删除 */
  function renderAdminAlbum() {
    var box = $('admin-album');
    if (!box) return;

    var album = state.album || [];
    box.textContent = '';

    if (!album.length) {
      var e = document.createElement('p');
      e.className = 'empty';
      e.textContent = '还没有照片或视频。';
      box.appendChild(e);
      return;
    }

    for (var i = 0; i < album.length; i++) {
      (function (idx) {
        var it = album[idx];
        var row = document.createElement('div');
        row.className = 'album-row';

        var thumb = document.createElement('div');
        thumb.className = 'album-thumb';
        if (isVideoIt(it)) {
          thumb.classList.add('is-video');
          if (it.poster) {
            var p = document.createElement('img');
            p.src = it.poster; p.alt = '';
            thumb.appendChild(p);
          }
        } else {
          var img = document.createElement('img');
          img.src = it.src; img.alt = ''; img.loading = 'lazy';
          thumb.appendChild(img);
        }
        row.appendChild(thumb);

        var body = document.createElement('div');
        body.className = 'album-body';
        body.appendChild(inputEl(it.caption, '', '一句说明（可留空）', 'album', idx, 'caption'));
        var meta = document.createElement('p');
        meta.className = 'album-meta';
        meta.textContent = (isVideoIt(it) ? '视频' : '图片') + ' · ' + it.src;
        body.appendChild(meta);
        row.appendChild(body);

        var acts = document.createElement('div');
        acts.className = 'album-acts';

        var up = document.createElement('button');
        up.type = 'button'; up.className = 'mini'; up.textContent = '↑';
        up.setAttribute('data-act', 'album-up'); up.setAttribute('data-index', String(idx));
        up.disabled = idx === 0;

        var down = document.createElement('button');
        down.type = 'button'; down.className = 'mini'; down.textContent = '↓';
        down.setAttribute('data-act', 'album-down'); down.setAttribute('data-index', String(idx));
        down.disabled = idx === album.length - 1;

        var del = document.createElement('button');
        del.type = 'button'; del.className = 'mini is-del'; del.textContent = '×';
        del.setAttribute('data-act', 'album-del'); del.setAttribute('data-index', String(idx));

        acts.appendChild(up); acts.appendChild(down); acts.appendChild(del);
        row.appendChild(acts);

        box.appendChild(row);
      })(i);
    }
  }

  /* 选文件 → 本地服务写进 assets/album/ → 路径入相册 */
  function uploadAlbum(files, type) {
    var list = [].slice.call(files || []);
    if (!list.length) return;

    if (!apiReady) {
      toast('上传要先双击 start.bat 启动本地服务');
      return;
    }

    var ok = 0;
    for (var i = 0; i < list.length; i++) {
      (function (file) {
        if (file.size > 24 * 1024 * 1024) {
          toast(file.name + ' 超过 24MB，已跳过');
          return;
        }
        fetch('/api/upload?name=' + encodeURIComponent(file.name), {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file
        })
          .then(function (r) { return r.json().then(function (j) { return { code: r.status, body: j }; }); })
          .then(function (res) {
            if (res.body && res.body.ok) {
              state.album.push({ type: type, src: res.body.src, caption: '', poster: '' });
              ok++;
              saveDraft();
              renderAdminPanel();
              renderAlbum();
              toast('已添加 ' + ok + ' 个');
            } else {
              toast((res.body && res.body.error) || '上传失败');
            }
          })
          .catch(function () {
            toast('上传失败，确认 start.bat 还在运行');
          });
      })(list[i]);
    }
  }

  /* 视频只接直链（.mp4/.webm…），平台页面链接放不进来，别给个打不开的卡 */
  function addVideoLink() {
    var url = window.prompt('粘贴视频直链（.mp4 / .webm，可直接播放的地址）');
    if (!url) return;
    url = url.trim();
    if (!/^https?:\/\//i.test(url)) {
      toast('需要 http(s) 开头的完整网址');
      return;
    }
    if (!/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url)) {
      toast('这个链接不是视频直链，放进来会播不了');
      return;
    }
    state.album.push({ type: 'video', src: url, caption: '', poster: '' });
    saveDraft();
    renderAdminPanel();
    renderAlbum();
    toast('已添加视频');
  }

  /* ---------------- 发布：导出 data.js ---------------- */

  function buildDataJs() {
    var payload = {
      version: (parseInt(state.version, 10) || 1) + 1,
      coupleName: state.coupleName,
      date: state.date,
      location: state.location,
      address: state.address,
      password: state.password,
      boardLeadHours: state.boardLeadHours,
      flow: state.flow,
      people: state.people,
      album: state.album
    };
    return 'window.WEDDING_DATA = ' + JSON.stringify(payload, null, 2) + ';\n';
  }

  function downloadText(filename, text) {
    var blob = new Blob([text], { type: 'text/javascript;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    // 顶部导航
    $('tabs').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.tab') : null;
      if (btn) switchView(btn.getAttribute('data-view'));
    });

    // 请柬页
    $('p-copy-addr').addEventListener('click', function () {
      copyText(state.address || state.location);
    });

    // 微信内置浏览器：屏蔽了高德 scheme，直接导航会白点，改成复制地址 + 提示
    $('p-map').addEventListener('click', function (e) {
      if (/MicroMessenger/i.test(navigator.userAgent)) {
        e.preventDefault();
        copyText(state.address || state.location, '微信内不能直接导航，地址已复制，粘贴到地图 App 即可');
      }
    });

    // 更新提示条
    $('btn-update').addEventListener('click', function () {
      location.reload();
    });

    // 品牌名双击 → 让「管理」入口显形（平时对宾客隐藏）
    $('brand').addEventListener('dblclick', function () {
      revealAdmin();
    });

    // 管理页解锁
    $('btn-unlock').addEventListener('click', function () {
      var v = $('admin-pass').value;
      if (!state.password) {
        toast('data.js 里没有设置密码');
        return;
      }
      if (v === state.password) {
        unlocked = true;
        $('admin-pass').value = '';
        renderAdminGuard();
      } else {
        toast('密码不对');
      }
    });
    $('admin-pass').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('btn-unlock').click();
    });

    // 基础信息保存
    $('btn-save-info').addEventListener('click', function () {
      state.coupleName = $('f-name').value.trim();
      state.date = $('f-date').value;
      state.location = $('f-location').value.trim();
      state.address = $('f-address').value.trim();

      var lead = parseInt($('f-lead').value, 10);
      state.boardLeadHours = (isNaN(lead) || lead < 0) ? 72 : Math.min(720, lead);

      saveDraft();
      renderPass();
      renderBoard();
      toast('基础信息已保存到本机');
    });

    // 密码修改
    $('btn-save-pass').addEventListener('click', function () {
      var v = $('f-password').value.trim();
      if (!v) { toast('请输入新密码'); return; }
      state.password = v;
      $('f-password').value = '';
      saveDraft();
      toast('密码已修改（记得导出 data.js）');
    });

    // 增删
    // 新增：直接按时间插到正确位置，不用再手动排
    $('btn-add-flow').addEventListener('click', function () {
      state.flow.push({ time: '00:00', task: '新环节', person: '', role: '', phone: '' });
      sortFlow();
      saveDraft();
      renderAdminPanel();
      renderBoard();
      toast('已按时间插入新环节');
    });
    $('btn-add-person').addEventListener('click', function () {
      state.people.push({ name: '新联系人', role: '', phone: '' });
      saveDraft();
      renderAdminPanel();
      renderBoard();
      toast('已新增联系人');
    });

    // 编辑区：输入同步 + 删除
    var panel = $('admin-panel');
    panel.addEventListener('input', function (e) {
      var el = e.target;
      if (!el.getAttribute) return;
      var list = el.getAttribute('data-list');
      if (!list || !el.getAttribute('data-field')) return;
      var idx = parseInt(el.getAttribute('data-index'), 10);
      var field = el.getAttribute('data-field');
      if (!state[list] || !state[list][idx]) return;
      state[list][idx][field] = el.value;
      saveDraft();
    });

    // 时间改完、光标离开那一栏，立刻按时间重排 —— 不用再点按钮
    panel.addEventListener('focusout', function (e) {
      var el = e.target;
      if (!el.getAttribute) return;
      if (el.getAttribute('data-list') !== 'flow') return;
      if (el.getAttribute('data-field') !== 'time') return;

      // 等焦点落定再动 DOM，保证待会儿能把焦点补回去
      setTimeout(function () {
        var active = document.activeElement;
        if (!autoSortFlow()) return;

        saveDraft();
        renderBoard();
        toast('已按时间重排');

        // 光标本来还在流程区里，就补回原处，不让人重新点
        if (active && active.focus && document.body.contains(active)) active.focus();
      }, 0);
    });
    panel.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!el) return;
      var act = el.getAttribute('data-act');
      var idx = parseInt(el.getAttribute('data-index'), 10);

      // 删除流程 / 联系人
      if (act === 'del') {
        var list = el.getAttribute('data-list');
        if (!state[list] || isNaN(idx)) return;
        state[list].splice(idx, 1);
        saveDraft();
        renderAdminPanel();
        renderBoard();
        return;
      }

      // 相册：上移 / 下移 / 删除
      if (act === 'album-up' || act === 'album-down' || act === 'album-del') {
        var album = state.album || [];
        if (!album[idx]) return;
        if (act === 'album-del') {
          album.splice(idx, 1);
        } else {
          var j = act === 'album-up' ? idx - 1 : idx + 1;
          if (j < 0 || j >= album.length) return;
          var tmp = album[j];
          album[j] = album[idx];
          album[idx] = tmp;
        }
        saveDraft();
        renderAdminPanel();
        renderAlbum();
      }
    });

    // 发布 / 导出 / 恢复
    $('btn-publish').addEventListener('click', publish);
    $('btn-export').addEventListener('click', function () {
      autoSortFlow();
      downloadText('data.js', buildDataJs());
      toast('已导出，覆盖原 data.js 后生效');
    });
    $('btn-reset').addEventListener('click', function () {
      if (!window.confirm('丢弃本机所有改动，回到 data.js 的基线内容？')) return;
      localStorage.removeItem(DRAFT_KEY);
      location.reload();
    });

    // ---------------- 甜蜜时刻 ----------------

    $('btn-add-photo').addEventListener('click', function () {
      if (!apiReady) { toast('上传要先双击 start.bat 启动本地服务'); return; }
      $('file-photo').click();
    });
    $('btn-add-video').addEventListener('click', function () {
      if (!apiReady) { toast('上传要先双击 start.bat 启动本地服务'); return; }
      $('file-video').click();
    });
    $('btn-add-link').addEventListener('click', addVideoLink);

    $('file-photo').addEventListener('change', function () {
      uploadAlbum(this.files, 'image');
      this.value = '';
    });
    $('file-video').addEventListener('change', function () {
      uploadAlbum(this.files, 'video');
      this.value = '';
    });

    // 灯箱：关闭 / 上一张 / 下一张 / 点背景关闭
    $('lb-close').addEventListener('click', closeLightbox);
    $('lb-prev').addEventListener('click', function () { stepLightbox(-1); });
    $('lb-next').addEventListener('click', function () { stepLightbox(1); });
    $('lightbox').addEventListener('click', function (e) {
      if (e.target === this || e.target.id === 'lb-stage') closeLightbox();
    });

    // 键盘：Esc 关、左右翻
    document.addEventListener('keydown', function (e) {
      if ($('lightbox').classList.contains('is-hidden')) return;
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
    });

    // 手机左右滑
    var sx = 0, sy = 0;
    var stage = $('lb-stage');
    stage.addEventListener('touchstart', function (e) {
      if (!e.touches || !e.touches.length) return;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    stage.addEventListener('touchend', function (e) {
      if (!e.changedTouches || !e.changedTouches.length) return;
      var dx = e.changedTouches[0].clientX - sx;
      var dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) stepLightbox(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  /* ---------------- 启动 ---------------- */

  /* 支持 #board / #admin / #pass 直达，方便把执行看板单独发给伴郎 */
  function viewFromHash() {
    var h = String(location.hash || '').replace(/^#/, '');
    return (h === 'board' || h === 'admin' || h === 'pass') ? h : 'pass';
  }

  /* 管理入口默认对宾客隐藏：地址带 #admin 或双击品牌名才显形 */
  function syncAdminTab() {
    var tab = document.querySelector('.tab[data-view="admin"]');
    if (!tab) return;
    var show = adminTabPinned || String(location.hash || '') === '#admin';
    tab.classList.toggle('is-hidden', !show);
  }

  function revealAdmin() {
    adminTabPinned = true;
    syncAdminTab();
    switchView('admin');
  }

  function init() {
    loadState();
    // 顶栏品牌名统一在启动时写一次：#admin 直达时也不会显示占位名
    $('brand').textContent = state.coupleName || '婚礼';
    bind();
    syncAdminTab();
    updateDirty();
    switchView(viewFromHash());
    detectApi();

    window.addEventListener('hashchange', function () {
      syncAdminTab();
      switchView(viewFromHash());
    });

    // 手机锁屏/切后台回来后立刻重算，否则显示的是几分钟前的环节
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (viewName === 'board') renderBoard();
      else if (viewName === 'pass') tick();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
