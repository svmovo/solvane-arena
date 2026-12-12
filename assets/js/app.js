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

  /* ---------- quality presets ---------- */
  /* detail is chosen from the screen budget; it drops only if the device
     genuinely cannot keep up, so a normal machine always runs 'high'. */
  var QUALITY = {
    low: { name: 'low', seg: 26, bloom: 0.7 },
    med: { name: 'med', seg: 40, bloom: 0.85 },
    high: { name: 'high', seg: 60, bloom: 1 },
    ultra: { name: 'ultra', seg: 84, bloom: 1.05 }
  };
  /* the frame buffer never exceeds this many device pixels: a 4K retina
     window still renders at a sane cost */
  var MAX_PIXELS = 2.4e6;
  var resScale = 1;
  var QORDER = ['low', 'med', 'high', 'ultra'];
  var Q = QUALITY.high;
  var forcedQuality = false;
  function setQuality(name) {
    if (!QUALITY[name] || Q === QUALITY[name]) return;
    Q = QUALITY[name];
    [hero, mapSf, viewSf, bigSf].forEach(function (sf) {
      if (!sf) return;
      sf.rd = -1;
      sf.dirty = true;
      sf.resize();
    });
    if (mapSf) drawMap();
    if (hero) drawHero(performance.now());
    if (viewSf) updatePreview();
    if (bigSf) drawView(bigSf, state.row, state.seat != null ? state.seat : Math.floor(NSEATS / 2));
  }

  /* ---------- canvas harness ---------- */
  function Surface(canvas, opts) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.hi = document.createElement('canvas');
    this.hctx = this.hi.getContext('2d', { alpha: false });
    this.buf = new E.Batch();
    this.w = 1; this.h = 1; this.dpr = 1; this.ss = -1; this.rd = 1;
    this.cam = new E.Camera();
    this.dirty = true;
    this.bloom = null; this.bloomWide = null;
    this.opts = opts || {};
    this.seats = [];
  }
  Surface.prototype.resize = function () {
    var r = this.cv.getBoundingClientRect();
    var dpr = Math.min(global.devicePixelRatio || 1, this.opts.maxDpr || 1.5);
    var w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    var budget = Math.sqrt(MAX_PIXELS / (w * h));
    if (dpr > budget) dpr = Math.max(1, budget);
    var rd = dpr * resScale * (this.motionScale || 1);
    if (this.w === w && this.h === h && this.dpr === dpr && this.rd === rd) return false;
    this.w = w; this.h = h; this.dpr = dpr; this.rd = rd;
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.hi.width = Math.max(2, Math.round(w * rd));
    this.hi.height = Math.max(2, Math.round(h * rd));
    this.bloom = E.makeBloom(this.hi.width, this.hi.height);
    this.bloomWide = E.makeBloomWide(this.hi.width, this.hi.height);
    this.dirty = true;
    return true;
  };

  /* ---------- cameras ---------- */
  var pointerS = { x: 0, y: 0 };

  function aerialCam(w, h, t, pointer) {
    var aspect = w / h;
    var fov = 40;
    var k = aspect < 1 ? 1.46 : clamp(1.66 / aspect, 1, 1.32);
    var dist = 408 * k;
    var el = 0.94 + Math.sin(t * 0.11) * 0.045 + pointerS.y * 0.014;
    var az = Math.sin(t * 0.052) * 0.17 + pointerS.x * 0.055;
    var cam = new E.Camera();
    cam.fov = fov;
    cam.pos = [Math.sin(az) * Math.cos(el) * dist, Math.sin(el) * dist, Math.cos(az) * Math.cos(el) * dist];
    cam.target = [-40, -8, -4];
    return cam;
  }

  function standParams() {
    var T = TIERS[state.tier];
    var g = S.tierRing(T, 0.55, 0);
    var yTop = T.y0 + (T.rows - 1) * T.dy;
    return {
      theta: S.secAngle(state.sec, 0.5),
      rx: g.rx, rz: g.rz,
      yMid: (T.y0 + yTop) / 2 + 0.6,
      yTop: yTop, y0: T.y0,
      arc: S.sectionArc(state.tier, state.sec)
    };
  }

  /* the framing the stand camera wants, in polar terms so the move can glide */
  function mapGoal(p, w, h) {
    var narrow = w < 900;
    var fov = narrow ? 58 : 40;
    var f = (h * 0.5) / Math.tan(fov * Math.PI / 360);
    var railW = narrow ? 0 : Math.min(250, w * 0.18);
    var free = w - railW - (narrow ? 24 : 60);
    var targetPx = narrow ? w * 0.94 : Math.min(free, w * 0.80);
    var dh = p.arc * f / targetPx;
    var maxDh = p.rx * 0.74;
    if (dh > maxDh) dh = maxDh;
    return {
      theta: p.theta, dh: dh, y: p.yMid, fov: fov,
      ox: narrow ? 0 : (railW + w) * 0.5 - w * 0.5,
      oy: narrow ? 0 : -h * 0.045
    };
  }

  function mapCamera(v, p) {
    var cam = new E.Camera();
    cam.fov = v.fov;
    cam.ox = v.ox; cam.oy = v.oy;
    var cx = S.shx(p.rx, v.theta), cz = S.shz(p.rz, v.theta);
    var l = Math.hypot(cx, cz) || 1;
    var nx = cx / l, nz = cz / l;
    cam.pos = [cx - nx * v.dh, v.y + v.dh * 0.19, cz - nz * v.dh];
    cam.target = [cx, v.y, cz];
    return cam;
  }

  function seatEye(row, seat) {
    var w = S.seatWorld(state.tier, state.sec, row, seat);
    var inward = E.norm([-w.c[0] / (w.r[0] * w.r[0]), 0, -w.c[2] / (w.r[1] * w.r[1])]);
    return [w.c[0] + inward[0] * 0.42, w.y + 1.16, w.c[2] + inward[2] * 0.42];
  }
  function seatCam(row, seat) {
    var cam = new E.Camera();
    var aspect = (state.aspect = state.aspect || 1.7);
    cam.fov = aspect < 1 ? 66 : 54;
    cam.pos = seatEye(row, seat);
    cam.target = [0, 0.4, 0];
    return cam;
  }

  /* ---------- render helpers ---------- */
  function renderSurface(sf, cam, opts) {
    var _t0 = performance.now();
    sf.cam = cam;
    var hctx = sf.hctx;
    var vw = sf.hi.width, vh = sf.hi.height;
    hctx.setTransform(sf.rd, 0, 0, sf.rd, 0, 0);
    var c2 = cam.copy();
    c2.update(sf.w, sf.h);
    sf.seats.length = 0;
    if (opts.detail) opts.detail.collect = sf.seats;
    opts.seg = Q.seg;
    S.render(hctx, c2, sf.buf, sf.w, sf.h, opts);

    var amount = (opts.bloomAmount == null ? 0.32 : opts.bloomAmount) * Q.bloom;
    if (amount > 0) {
      var sc = sf.bloom.getContext('2d');
      sc.setTransform(1, 0, 0, 1, 0, 0);
      sc.clearRect(0, 0, sf.bloom.width, sf.bloom.height);
      sc.drawImage(sf.hi, 0, 0, vw, vh, 0, 0, sf.bloom.width, sf.bloom.height);
      var wc = sf.bloomWide.getContext('2d');
      wc.setTransform(1, 0, 0, 1, 0, 0);
      wc.clearRect(0, 0, sf.bloomWide.width, sf.bloomWide.height);
      wc.drawImage(sf.hi, 0, 0, vw, vh, 0, 0, sf.bloomWide.width, sf.bloomWide.height);
      E.bloomPass(hctx, sf.bloom, amount, sf.bloomWide);
    }

    /* downsample the supersampled frame: this is the anti-aliasing */
    var ctx = sf.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sf.hi, 0, 0, vw, vh, 0, 0, sf.cv.width, sf.cv.height);

    /* vignette in css pixels */
    ctx.setTransform(sf.dpr, 0, 0, sf.dpr, 0, 0);
    var g = ctx.createRadialGradient(sf.w * 0.5, sf.h * 0.46, Math.min(sf.w, sf.h) * 0.22,
      sf.w * 0.5, sf.h * 0.52, Math.max(sf.w, sf.h) * 0.80);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.62, 'rgba(0,0,0,' + ((opts.vignette == null ? 0.5 : opts.vignette) * 0.34).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(0,0,0,' + (opts.vignette == null ? 0.5 : opts.vignette).toFixed(3) + ')');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, sf.w, sf.h);
    sf.lastMs = Math.min(400, performance.now() - _t0);
  }

  /* ---------- hero ---------- */
  var hero = null, mapSf = null, viewSf = null, bigSf = null;
  var reduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var pointer = { x: 0, y: 0 };
  var heroVisible = true, mapVisible = true;
  var t0 = performance.now();

  function drawHero(now) {
    if (!hero) return;
    var t = (now - t0) / 1000;
    var cam = aerialCam(hero.w, hero.h, reduced ? 0 : t, pointer);
    renderSurface(hero, cam, { warm: true, haze: 1, cones: 1, vignette: 0.60, bloomAmount: 0.12 });
  }

  var mapView = { theta: 0, dh: 0, y: 0, ox: 0, oy: 0, fov: 40, init: false };
  /* a section change is a timed, eased camera move: it always finishes,
     always takes the same time for the same distance, and never allocates */
  var move = {
    on: false, t: 0, dur: 1,
    th0: 0, th1: 0, dh0: 0, dh1: 0, y0: 0, y1: 0, f0: 0, f1: 0, ox0: 0, ox1: 0, oy0: 0, oy1: 0
  };
  function shortDelta(a, b) { return ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI; }
  function startMove(goal) {
    var d = Math.abs(shortDelta(mapView.theta, goal.theta));
    move.on = true;
    move.t = 0;
    move.dur = 0.80 + 0.55 * Math.min(1, d / (Math.PI * 0.7));
    move.th0 = mapView.theta;
    move.th1 = mapView.theta + shortDelta(mapView.theta, goal.theta);
    move.dh0 = mapView.dh; move.dh1 = goal.dh;
    move.y0 = mapView.y; move.y1 = goal.y;
    move.f0 = mapView.fov; move.f1 = goal.fov;
    move.ox0 = mapView.ox; move.ox1 = goal.ox;
    move.oy0 = mapView.oy; move.oy1 = goal.oy;
  }

  function drawMap() {
    if (!mapSf || !mapSf.standParams) return;
    var p = mapSf.standParams;
    var cam = mapCamera(mapView, p);
    renderSurface(mapSf, cam, {
      warm: false, haze: 0.7, cones: 0.35, vignette: 0.60, bloomAmount: 0.085,
      detail: {
        tier: state.tier, sec: state.sec, row: state.row, hover: state.hover,
        sel: state.seat != null ? { row: state.row, seat: state.seat } : null,
        sections: [(state.sec + SEC - 1) % SEC, state.sec, (state.sec + 1) % SEC]
      }
    });
  }

  function drawView(sf, row, seat) {
    if (!sf) return;
    state.aspect = sf.w / sf.h;
    var cam = seatCam(row, seat);
    renderSurface(sf, cam, { warm: false, haze: 0.85, cones: 0.8, vignette: 0.50, bloomAmount: 0.095 });
  }

  /* ---------- main loop ---------- */
  var last = 0, heroMs = 16, qCheck = 0, frameNo = 0, scrolling = 0;
  function frame(now) {
    var dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;

    pointerS.x = E.damp(pointerS.x, pointer.x, 3.6, dt);
    pointerS.y = E.damp(pointerS.y, pointer.y, 3.6, dt);

    if (hero && heroVisible) {
      hero.resize();
      /* while the page is scrolling, the hero gives up every other frame so
         the scroll itself stays smooth; the orbit is slow enough that this
         is invisible */
      if (scrolling > 0 && (frameNo & 1)) {
        scrolling -= dt;
      } else {
        if (scrolling > 0) scrolling -= dt;
        var a = performance.now();
        drawHero(now);
        heroMs = heroMs * 0.9 + (performance.now() - a) * 0.1;
      }
    }
    frameNo++;

    if (mapSf && mapVisible) {
      mapSf.resize();
      var p = mapSf.standParams;
      var goal = mapGoal(p, mapSf.w, mapSf.h);
      if (!mapView.init) {
        mapView.theta = goal.theta; mapView.dh = goal.dh; mapView.y = goal.y;
        mapView.ox = goal.ox; mapView.oy = goal.oy; mapView.fov = goal.fov;
        mapView.init = true;
        mapSf.dirty = true;
        mapSf.retarget = false;
      }
      if (mapSf.retarget) {
        mapSf.retarget = false;
        startMove(goal);
        mapSf.motionScale = 0.70; mapSf.rd = -1; mapSf.resize();
      }
      if (move.on) {
        move.t = Math.min(1, move.t + dt / move.dur);
        var t2 = move.t, e = t2 < 0.5 ? 4 * t2 * t2 * t2 : 1 - Math.pow(-2 * t2 + 2, 3) / 2;
        var arc = Math.sin(Math.PI * e);
        mapView.theta = move.th0 + (move.th1 - move.th0) * e;
        mapView.dh = (move.dh0 + (move.dh1 - move.dh0) * e) * (1 + 0.17 * arc);
        mapView.y = move.y0 + (move.y1 - move.y0) * e;
        mapView.fov = move.f0 + (move.f1 - move.f0) * e + 2.6 * arc;
        mapView.ox = move.ox0 + (move.ox1 - move.ox0) * e;
        mapView.oy = move.oy0 + (move.oy1 - move.oy0) * e;
        if (move.t >= 1) { move.on = false; mapSf.motionScale = 1; mapSf.rd = -1; mapSf.resize(); }
        drawMap();
        mapSf.dirty = false;
      } else if (mapSf.dirty) {
        drawMap();
        mapSf.dirty = false;
      }
    }

    /* only step the detail down when the device really is struggling */
    /* hold a steady frame: shrink the render target before dropping detail */
    qCheck += dt;
    if (qCheck > 1.6 && !forcedQuality) {
      qCheck = 0;
      if (heroMs > 21 && resScale > 0.66) {
        resScale = Math.max(0.66, resScale * 0.84);
        [hero, mapSf, viewSf, bigSf].forEach(function (sf) { if (sf) { sf.rd = -1; sf.dirty = true; } });
      } else if (heroMs > 30) {
        var idx = QORDER.indexOf(Q.name);
        if (idx > 0) setQuality(QORDER[idx - 1]);
      } else if (heroMs < 9 && resScale < 1) {
        resScale = Math.min(1, resScale * 1.12);
        [hero, mapSf, viewSf, bigSf].forEach(function (sf) { if (sf) { sf.rd = -1; sf.dirty = true; } });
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
      mapSf.dirty = true;
      mapSf.retarget = true;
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
    var qp = (global.location.search.match(/[?&]q=(low|med|high|ultra)/) || [])[1];
    if (qp) { forcedQuality = true; Q = QUALITY[qp]; }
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

    // a scroll should never compete with a full-rate hero render
    global.addEventListener('scroll', function () { scrolling = 0.35; }, { passive: true });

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
        if (mapSf) { mapSf.dirty = true; mapSf.retarget = true; }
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
      get qualityName() { return Q.name; },
      firstFreeSeat: function () {
        for (var s = 0; s < NSEATS; s++) if (!S.sold(state.tier, state.sec, state.row, s)) return s;
        return null;
      }
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
