/* ============================================================
   Solvane Arena - interaction, cameras and ticket panel
   ============================================================ */
(function (global) {
  'use strict';

  var E = global.ENG, S = global.SCENE;
  var TAU = E.TAU, clamp = E.clamp, lerp = E.lerp, vlerp = E.vlerp;
  var TIERS = S.TIERS, NSEATS = S.NSEATS, SEC = S.SEC;
  var ROWS = TIERS.lower.rows;
  var ROW_LETTERS = 'ABCDEFGHIJKLMN';

  var state = { tier: 'lower', sec: 2, row: 7, seat: null, hover: null };
  var hold = null;

  /* ---------- dom ---------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  var dom = {};

  /* ---------- canvas harness ---------- */
  function Surface(canvas, opts) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.buf = new E.Buffer();
    this.w = 1; this.h = 1; this.dpr = 1;
    this.cam = new E.Camera();
    this.goal = null;
    this.dirty = true;
    this.bloomCanvas = null;
    this.opts = opts || {};
    this.seats = [];
  }
  Surface.prototype.resize = function () {
    var r = this.cv.getBoundingClientRect();
    var dpr = Math.min(global.devicePixelRatio || 1, this.opts.maxDpr || 2);
    var w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (this.w === w && this.h === h && this.dpr === dpr) return false;
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.bloomCanvas = E.makeBloom(this.cv.width, this.cv.height);
    this.dirty = true;
    return true;
  };

  /* ---------- cameras ---------- */
  function aerialCam(w, h, t, pointer) {
    var aspect = w / h;
    var fov = 40;
    var k = aspect < 1 ? 1.42 : clamp(1.62 / aspect, 1, 1.30);
    var dist = 415 * k;
    var el = 0.90 + (pointer ? pointer.y * 0.015 : 0);
    var az = Math.sin(t * 0.055) * 0.14 + (pointer ? pointer.x * 0.045 : 0);
    var cam = new E.Camera();
    cam.fov = fov;
    cam.pos = [Math.sin(az) * Math.cos(el) * dist, Math.sin(el) * dist, Math.cos(az) * Math.cos(el) * dist];
    cam.target = [-46, -10, -6];
    return cam;
  }

  // stand camera is parameterised in polar terms so it can arc around the bowl
  function standParams() {
    var T = TIERS[state.tier];
    var g = S.tierRing(T, 0.55, 0);
    var yTop = T.y0 + (T.rows - 1) * T.dy;
    return {
      theta: S.secAngle(state.sec, 0.5),
      rx: g.rx, rz: g.rz,
      yMid: (T.y0 + yTop) / 2 + 0.6,
      yTop: yTop, y0: T.y0
    };
  }
  function standCam(p, w, h) {
    var aspect = w / h;
    var narrow = w < 900;
    var fov = narrow ? 58 : 40;
    var cam = new E.Camera();
    cam.fov = fov;
    var f = (h * 0.5) / Math.tan(fov * Math.PI / 360);
    var arc = 2 * Math.PI * p.rx / SEC;
    // pixel width the section should span, and where its centre should land
    var railW = narrow ? 0 : Math.min(250, w * 0.18);
    var free = w - railW - (narrow ? 24 : 60);
    var targetPx = narrow ? w * 0.94 : Math.min(free, w * 0.80);
    var dh = arc * f / targetPx;
    var maxDh = p.rx - 12;
    if (dh > maxDh) dh = maxDh;
    cam.ox = narrow ? 0 : (railW + w) * 0.5 - w * 0.5;
    cam.oy = narrow ? 0 : -h * 0.045;
    var th = p.theta;
    var tx = p.rx * Math.cos(th), tz = p.rz * Math.sin(th);
    cam.pos = [tx - Math.cos(th) * dh, p.yMid + dh * 0.19, tz - Math.sin(th) * dh];
    cam.target = [tx, p.yMid, tz];
    return cam;
  }

  function seatEye(row, seat) {
    var w = S.seatWorld(state.tier, state.sec, row, seat);
    var inward = E.norm([-w.c[0] / (w.r[0] * w.r[0]), 0, -w.c[2] / (w.r[1] * w.r[1])]);
    var eye = [w.c[0] + inward[0] * 0.45, w.y + 1.18, w.c[2] + inward[2] * 0.45];
    return eye;
  }
  function seatCam(row, seat, w, h) {
    var cam = new E.Camera();
    var aspect = w / h;
    cam.fov = aspect < 1 ? 68 : 56;
    cam.pos = seatEye(row, seat);
    cam.target = [0, 0.2, 0];
    return cam;
  }

  /* ---------- render helpers ---------- */
  function renderSurface(sf, cam, opts) {
    sf.cam = cam;
    var ctx = sf.ctx;
    ctx.setTransform(sf.dpr, 0, 0, sf.dpr, 0, 0);
    var c2 = cam.copy();
    c2.update(sf.w, sf.h);
    sf.seats.length = 0;
    if (opts.detail) opts.detail.collect = sf.seats;
    S.render(ctx, c2, sf.buf, sf.w, sf.h, opts);
    if (sf.opts.bloom !== false) {
      E.applyBloom(ctx, sf.cv, sf.bloomCanvas, opts.bloomAmount == null ? 0.32 : opts.bloomAmount, 16);
    }
    // soft vignette
    var g = ctx.createRadialGradient(sf.w * 0.5, sf.h * 0.45, Math.min(sf.w, sf.h) * 0.25,
      sf.w * 0.5, sf.h * 0.5, Math.max(sf.w, sf.h) * 0.78);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,' + (opts.vignette == null ? 0.55 : opts.vignette) + ')');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, sf.w, sf.h);
  }

  /* ---------- hero ---------- */
  var hero = null, mapSf = null, viewSf = null, bigSf = null;
  var reduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var pointer = { x: 0, y: 0 };
  var heroVisible = true, mapVisible = true;
  var t0 = performance.now();

  function drawHero(now) {
    var t = (now - t0) / 1000;
    var cam = aerialCam(hero.w, hero.h, reduced ? 0 : t, pointer);
    renderSurface(hero, cam, { warm: true, haze: 1, vignette: 0.62, bloomAmount: 0.34 });
  }

  function drawMap() {
    var p = mapSf.standParams;
    var cam = standCam(p, mapSf.w, mapSf.h);
    renderSurface(mapSf, cam, {
      warm: false, haze: 0.55, vignette: 0.6, bloomAmount: 0.26,
      detail: { tier: state.tier, sec: state.sec, row: state.row, hover: state.hover, sel: state.seat != null ? { row: state.row, seat: state.seat } : null }
    });
  }

  function drawView(sf, row, seat) {
    if (!sf) return;
    var cam = seatCam(row, seat, sf.w, sf.h);
    renderSurface(sf, cam, { warm: false, haze: 0.7, vignette: 0.45, bloomAmount: 0.3 });
  }

  /* ---------- camera smoothing ---------- */
  function smoothCamera(sf, targetCam, dt, speed) {
    var k = 1 - Math.pow(0.0015, dt * (speed || 1));
    sf.cam.pos = vlerp(sf.cam.pos, targetCam.pos, k);
    sf.cam.target = vlerp(sf.cam.target, targetCam.target, k);
    sf.cam.fov = lerp(sf.cam.fov, targetCam.fov, k);
  }

  /* ---------- main loop ---------- */
  var last = 0, acc = 0;
  function frame(now) {
    var dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    acc += dt;

    // hero: continuous slow orbit (throttled to ~40fps)
    if (hero && heroVisible && acc > 0.024) {
      acc = 0;
      hero.resize();
      drawHero(now);
    }

    // map: settle toward the goal camera, redraw while moving or dirty
    if (mapSf && mapVisible) {
      mapSf.resize();
      var p = mapSf.standParams;
      var goal = standCam(p, mapSf.w, mapSf.h);
      var moved = false;
      if (!mapSf.cam || !mapSf.settled) {
        smoothCamera(mapSf, goal, dt, 1.35);
        var d = Math.hypot(mapSf.cam.pos[0] - goal.pos[0], mapSf.cam.pos[1] - goal.pos[1], mapSf.cam.pos[2] - goal.pos[2]);
        moved = d > 0.02;
        mapSf.settled = !moved;
        drawMap();
      } else if (mapSf.dirty) {
        drawMap();
        mapSf.dirty = false;
      }
    }
    requestAnimationFrame(frame);
  }

  /* ---------- selection ---------- */
  function sectionNumber(tier, sec) {
    return (tier === 'lower' ? 101 : 201) + sec;
  }

  function setSection(sec, tier, keepSeat) {
    if (tier) state.tier = tier;
    state.sec = ((sec % SEC) + SEC) % SEC;
    if (!keepSeat) state.seat = null;
    state.hover = null;
    if (mapSf) {
      mapSf.standParams = standParams();
      mapSf.settled = false;
      mapSf.dirty = true;
    }
    syncUI();
    updatePreview();
  }

  function setRow(row) {
    state.row = clamp(row, 0, ROWS - 1);
    if (state.seat != null && S.sold(state.tier, state.sec, state.row, state.seat)) state.seat = null;
    if (mapSf) mapSf.dirty = true;
    syncUI();
    updatePreview();
  }

  function setSeat(seat) {
    if (seat == null) { state.seat = null; }
    else {
      if (S.sold(state.tier, state.sec, state.row, seat)) return;
      state.seat = seat;
    }
    if (mapSf) mapSf.dirty = true;
    syncUI();
    updatePreview();
  }

  function clearHold() { hold = null; }

  /* ---------- pricing ---------- */
  function currentPrice() { return S.price(state.tier, state.sec, state.row); }

  /* ---------- ui sync ---------- */
  function syncUI() {
    var secNo = sectionNumber(state.tier, state.sec);
    var free = S.secFree(state.tier, state.sec);

    // rail chips
    $$('.chip').forEach(function (el) {
      var on = el.dataset.tier === state.tier && +el.dataset.sec === state.sec;
      el.classList.toggle('on', on);
    });
    var chip = $('.chip.on');
    if (chip && chip.scrollIntoView) {
      var list = chip.parentNode;
      if (list.scrollWidth > list.clientWidth) {
        chip.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduced ? 'auto' : 'smooth' });
      }
    }

    dom.secTag.textContent = 'SEC ' + secNo;
    dom.secSub.textContent = free.free + (free.free === 1 ? ' seat free' : ' seats free');

    dom.rowLabel.textContent = 'ROW ' + ROW_LETTERS[state.row];
    dom.rowRange.textContent = (state.row + 1) + ' / ' + ROWS;

    if (state.seat == null) {
      dom.selMain.textContent = 'No seat picked';
      dom.selSub.textContent = 'Section ' + secNo + ' · Row ' + ROW_LETTERS[state.row] + ' · tap a seat';
      dom.price.textContent = '—';
      dom.priceNote.textContent = 'per seat';
      dom.buy.disabled = true;
      dom.buy.classList.add('is-off');
    } else {
      dom.selMain.textContent = 'Seat ' + (state.seat + 1);
      dom.selSub.textContent = 'Section ' + secNo + ' · Row ' + ROW_LETTERS[state.row] + ' · Seat ' + (state.seat + 1);
      dom.price.textContent = '€' + currentPrice();
      dom.priceNote.textContent = 'per seat · fees in';
      dom.buy.disabled = false;
      dom.buy.classList.remove('is-off');
    }
    dom.buy.querySelector('.buy-label').textContent = state.seat == null ? 'Pick a seat' : 'Buy tickets';

    // row strip
    buildStrip();
  }

  function buildStrip() {
    var html = '';
    for (var s = 0; s < NSEATS; s++) {
      var sold = S.sold(state.tier, state.sec, state.row, s);
      var cls = 'sq' + (sold ? ' taken' : '') + (state.seat === s ? ' on' : '');
      html += '<button class="' + cls + '" data-seat="' + s + '" ' + (sold ? 'disabled' : '') +
        ' aria-label="Seat ' + (s + 1) + (sold ? ' taken' : ' available') + '">' + (s + 1) + '</button>';
    }
    dom.strip.innerHTML = html;
    var on = dom.strip.querySelector('.sq.on');
    if (on) {
      var box = dom.strip;
      var left = on.offsetLeft - box.clientWidth / 2 + on.offsetWidth / 2;
      box.scrollTo({ left: Math.max(0, left), behavior: reduced ? 'auto' : 'smooth' });
    }
  }

  /* ---------- preview ---------- */
  function updatePreview() {
    if (!viewSf) return;
    var row = state.row, seat = state.seat != null ? state.seat : Math.floor(NSEATS / 2);
    drawView(viewSf, row, seat);
    var eye = seatEye(row, seat);
    var dist = Math.hypot(eye[0], eye[2]);
    var up = eye[1];
    dom.viewLabel.textContent = state.seat != null
      ? 'View from seat ' + (state.seat + 1) + ', row ' + ROW_LETTERS[row]
      : 'View from row ' + ROW_LETTERS[row] + ' (middle seat)';
    dom.viewMeta.textContent = Math.round(dist) + ' m to the centre spot · ' + up.toFixed(1) + ' m above the pitch';
  }

  /* ---------- pointer picking ---------- */
  function pointInPoly(pts, x, y) {
    var inside = false;
    for (var i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
      var xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function hitSeat(sf, x, y) {
    var best = null;
    for (var i = 0; i < sf.seats.length; i++) {
      var s = sf.seats[i];
      if (pointInPoly(s.pts, x, y)) {
        if (!best || s.d < best.d) best = s;
      }
    }
    return best;
  }

  function bindMapEvents() {
    var cv = mapSf.cv;
    var downAt = null;

    cv.addEventListener('pointermove', function (e) {
      var r = cv.getBoundingClientRect();
      var h = hitSeat(mapSf, e.clientX - r.left, e.clientY - r.top);
      var next = h ? { row: h.row, seat: h.seat } : null;
      var changed = (!!next !== !!state.hover) || (next && state.hover && (next.row !== state.hover.row || next.seat !== state.hover.seat));
      if (changed) {
        state.hover = next;
        mapSf.dirty = true;
      }
      cv.style.cursor = h ? (h.sold ? 'not-allowed' : 'pointer') : 'default';
    });
    cv.addEventListener('pointerleave', function () {
      if (state.hover) { state.hover = null; mapSf.dirty = true; }
    });
    cv.addEventListener('pointerdown', function (e) {
      downAt = { x: e.clientX, y: e.clientY, t: Date.now() };
    });
    cv.addEventListener('pointerup', function (e) {
      if (!downAt) return;
      var moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
      downAt = null;
      if (moved > 12) return;
      var r = cv.getBoundingClientRect();
      var h = hitSeat(mapSf, e.clientX - r.left, e.clientY - r.top);
      if (h && !h.sold) { setSeat(h.seat); }
      else if (h && h.sold) { flash('That seat is taken'); }
    });
  }

  function flash(msg) {
    dom.toast.textContent = msg;
    dom.toast.classList.add('show');
    clearTimeout(flash._t);
    flash._t = setTimeout(function () { dom.toast.classList.remove('show'); }, 1800);
  }

  /* ---------- rail ---------- */
  function buildRail() {
    var html = '';
    ['lower', 'upper'].forEach(function (tier) {
      html += '<div class="chip-row" data-tier="' + tier + '">';
      for (var s = 0; s < SEC; s++) {
        var free = S.secFree(tier, s);
        var ratio = free.free / free.total;
        var cls = 'chip' + (ratio < 0.02 ? ' full' : '') + (tier === state.tier && s === state.sec ? ' on' : '');
        html += '<button class="' + cls + '" data-tier="' + tier + '" data-sec="' + s + '">' +
          '<span class="chip-no">' + sectionNumber(tier, s) + '</span>' +
          '<span class="chip-bar"><i style="width:' + Math.round(ratio * 100) + '%"></i></span>' +
          '<span class="chip-price">from €' + S.price(tier, s, ROWS - 1) + '</span>' +
          '</button>';
      }
      html += '</div>';
    });
    dom.rail.innerHTML = html;
    $$('.chip', dom.rail).forEach(function (el) {
      el.addEventListener('click', function () {
        if (el.classList.contains('full')) { flash('Section ' + sectionNumber(el.dataset.tier, +el.dataset.sec) + ' is sold out'); return; }
        setSection(+el.dataset.sec, el.dataset.tier, false);
      });
    });
  }

  /* ---------- checkout ---------- */
  function openCheckout() {
    if (state.seat == null) return;
    var secNo = sectionNumber(state.tier, state.sec);
    dom.coSec.textContent = 'SEC ' + secNo;
    dom.coSeat.textContent = 'Row ' + ROW_LETTERS[state.row] + ' · Seat ' + (state.seat + 1);
    dom.coPrice.textContent = '€' + currentPrice();
    dom.coTotal.textContent = '€' + currentPrice();
    dom.coRef.textContent = 'SOL-' + secNo + '-' + ROW_LETTERS[state.row] + (state.seat + 1);
    dom.coDone.hidden = true;
    dom.coForm.hidden = false;
    hold = { until: Date.now() + 10 * 60 * 1000 };
    tickHold();
    dom.modal.classList.add('open');
    dom.modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('locked');
  }
  function closeCheckout() {
    dom.modal.classList.remove('open');
    dom.modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('locked');
  }
  function tickHold() {
    if (!hold) return;
    var left = Math.max(0, hold.until - Date.now());
    var m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    dom.coTimer.textContent = ('0' + m).slice(-2) + ':' + ('0' + s).slice(-2);
    if (left <= 0) { hold = null; dom.coTimer.textContent = '00:00'; return; }
    setTimeout(tickHold, 500);
  }

  /* ---------- boot ---------- */
  function init() {
    dom.rail = $('#rail');
    dom.secTag = $('#secTag');
    dom.secSub = $('#secSub');
    dom.rowLabel = $('#rowLabel');
    dom.rowRange = $('#rowRange');
    dom.selMain = $('#selMain');
    dom.selSub = $('#selSub');
    dom.price = $('#priceVal');
    dom.priceNote = $('#priceNote');
    dom.buy = $('#buyBtn');
    dom.strip = $('#seatStrip');
    dom.viewLabel = $('#viewLabel');
    dom.viewMeta = $('#viewMeta');
    dom.toast = $('#toast');
    dom.modal = $('#checkout');
    dom.coSec = $('#coSec');
    dom.coSeat = $('#coSeat');
    dom.coPrice = $('#coPrice');
    dom.coTotal = $('#coTotal');
    dom.coRef = $('#coRef');
    dom.coTimer = $('#coTimer');
    dom.coForm = $('#coForm');
    dom.coDone = $('#coDone');

    hero = new Surface($('#heroCanvas'), { maxDpr: 2 });
    mapSf = new Surface($('#mapCanvas'), { maxDpr: 2 });
    viewSf = new Surface($('#viewCanvas'), { maxDpr: 2 });
    mapSf.standParams = standParams();
    mapSf.cam = standCam(mapSf.standParams, 1200, 800);

    buildRail();
    syncUI();
    bindMapEvents();

    dom.strip.addEventListener('click', function (e) {
      var b = e.target.closest('.sq');
      if (!b || b.disabled) return;
      setSeat(+b.dataset.seat);
    });
    $('#rowPrev').addEventListener('click', function () { setRow(state.row - 1); });
    $('#rowNext').addEventListener('click', function () { setRow(state.row + 1); });
    dom.buy.addEventListener('click', openCheckout);
    $('#coClose').addEventListener('click', closeCheckout);
    $('#coCancel').addEventListener('click', closeCheckout);
    $('#coConfirm').addEventListener('click', function () {
      dom.coForm.hidden = true;
      dom.coDone.hidden = false;
      hold = null;
    });
    $('#coFinish').addEventListener('click', function () {
      closeCheckout();
      flash('Seat held in this demo only - nothing was charged');
    });
    dom.modal.addEventListener('click', function (e) { if (e.target === dom.modal) closeCheckout(); });

    // preview expand
    var bigWrap = $('#bigView');
    $('#expandView').addEventListener('click', function () {
      bigWrap.classList.add('open');
      bigWrap.setAttribute('aria-hidden', 'false');
      bigSf = new Surface($('#bigCanvas'), { maxDpr: 2 });
      requestAnimationFrame(function () {
        bigSf.resize();
        drawView(bigSf, state.row, state.seat != null ? state.seat : Math.floor(NSEATS / 2));
      });
    });
    $('#bigClose').addEventListener('click', function () {
      bigWrap.classList.remove('open');
      bigWrap.setAttribute('aria-hidden', 'true');
    });

    // keyboard
    document.addEventListener('keydown', function (e) {
      if (e.target.matches('input, textarea')) return;
      if (dom.modal.classList.contains('open')) {
        if (e.key === 'Escape') closeCheckout();
        return;
      }
      var step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
      if (!step) return;
      if (!isInView()) return;
      e.preventDefault();
      if (step[0]) setRow(state.row + step[0]);
      else {
        var base = state.seat == null ? -1 : state.seat;
        var next = clamp(base + step[1], 0, NSEATS - 1);
        if (S.sold(state.tier, state.sec, state.row, next)) {
          var dir = step[1] > 0 ? 1 : -1;
          while (next >= 0 && next < NSEATS && S.sold(state.tier, state.sec, state.row, next)) next += dir;
        }
        if (next >= 0 && next < NSEATS) setSeat(next);
      }
    });

    // hero pointer parallax
    var heroEl = $('#hero');
    heroEl.addEventListener('pointermove', function (e) {
      var r = heroEl.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      pointer.y = ((e.clientY - r.top) / r.height - 0.5) * 2;
    });
    heroEl.addEventListener('pointerleave', function () { pointer.x = 0; pointer.y = 0; });

    // visibility
    if ('IntersectionObserver' in global) {
      new IntersectionObserver(function (es) {
        es.forEach(function (en) { heroVisible = en.isIntersecting; });
      }, { threshold: 0.02 }).observe($('#hero'));
      new IntersectionObserver(function (es) {
        es.forEach(function (en) {
          mapVisible = en.isIntersecting;
          if (mapVisible && mapSf) { mapSf.dirty = true; }
        });
      }, { threshold: 0.02 }).observe($('#seating'));
    }

    // resize
    var rt = null;
    global.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        hero.resize(); mapSf.resize(); viewSf.resize();
        if (mapSf) { mapSf.settled = true; mapSf.dirty = true; }
        if (bigSf) { bigSf.resize(); drawView(bigSf, state.row, state.seat != null ? state.seat : 13); }
        updatePreview();
      }, 120);
    });

    // first paint
    requestAnimationFrame(function () {
      hero.resize();
      mapSf.resize();
      viewSf.resize();
      drawHero(performance.now());
      mapSf.cam = standCam(mapSf.standParams, mapSf.w, mapSf.h);
      mapSf.settled = true;
      drawMap();
      updatePreview();
      document.body.classList.add('ready');
    });
    requestAnimationFrame(frame);

    function isInView() {
      var r = $('#seating').getBoundingClientRect();
      return r.top < global.innerHeight * 0.5 && r.bottom > global.innerHeight * 0.5;
    }

    // debug / test hook
    global.SOLVANE = {
      state: state,
      setSection: setSection,
      setRow: setRow,
      setSeat: setSeat,
      seatScreen: function (row, seat) {
        for (var i = 0; i < mapSf.seats.length; i++) {
          var s = mapSf.seats[i];
          if (s.row === row && s.seat === seat) {
            var x = 0, y = 0;
            for (var k = 0; k < s.pts.length; k += 2) { x += s.pts[k]; y += s.pts[k + 1]; }
            var n = s.pts.length / 2;
            var r = mapSf.cv.getBoundingClientRect();
            return { x: r.left + x / n, y: r.top + y / n, sold: s.sold };
          }
        }
        return null;
      },
      _map: mapSf,
      firstFreeSeat: function () {
        for (var s = 0; s < NSEATS; s++) if (!S.sold(state.tier, state.sec, state.row, s)) return s;
        return null;
      }
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
