/* ============================================================
   Solvane Arena - the stadium, modelled once and drawn from any camera

   v2 rendering: smooth superelliptical bowl, four-light shading, dense
   seat rows, ribbed roof, lit facade, volumetric floodlight cones.

   The whole scene is drawn as a fixed, painter-ordered stack of layers and
   every layer batches its facets by colour, so a frame costs a few dozen
   fills instead of a few thousand. Nothing in the draw path allocates once
   it has warmed up.
   ============================================================ */
(function (global) {
  'use strict';

  var E = global.ENG;
  var TAU = E.TAU;
  var clamp = E.clamp, lerp = E.lerp, mixc = E.mixc, scalec = E.scalec;

  /* ---------------- dimensions (metres) ---------------- */
  var PITCH = { L: 105, W: 68 };
  var SEC = 12;            // ticketing sections around the bowl, per tier
  var NSEATS = 26;         // seats in a row
  var TIERS = {
    lower: { key: 'lower', rows: 14, y0: 1.5, dy: 0.84, r0: [63, 45], r1: [85, 61], label: 'Lower bowl' },
    upper: { key: 'upper', rows: 14, y0: 16.6, dy: 0.86, r0: [87, 62], r1: [111, 79], label: 'Upper tier' }
  };
  var FACADE = { r: [126, 91], y0: 0, y1: 38 };
  var ROOF = { ri: [117, 85], ro: [132, 97], y: 43.5, lip: 38.4 };

  /* the bowl is a superellipse: 1 = ellipse, lower = squarer corners */
  var SHAPE_E = 0.66;

  /* ---------------- palette ---------------- */
  var C = {
    pitchA: [58, 130, 58],
    pitchB: [72, 148, 64],
    seatFree: [58, 168, 138],
    seatTaken: [30, 36, 44],
    seatSel: [246, 196, 108],
    seatHover: [214, 250, 238],
    amber: [242, 182, 98],
    glass: [196, 150, 96],
    apron: [21, 24, 30]
  };

  var FOG = [8, 11, 17];

  /* ---------------- shape ---------------- */
  function sp(v) { return v < 0 ? -Math.pow(-v, SHAPE_E) : Math.pow(v, SHAPE_E); }
  function shx(rx, th) { return rx * sp(Math.cos(th)); }
  function shz(rz, th) { return rz * sp(Math.sin(th)); }
  function pt(rx, rz, th) { return [shx(rx, th), 0, shz(rz, th)]; }

  function tierRing(T, u, th) {
    return {
      rx: lerp(T.r0[0], T.r1[0], u),
      rz: lerp(T.r0[1], T.r1[1], u),
      y: T.y0 + u * (T.rows - 1) * T.dy
    };
  }
  function secAngle(secIdx, f) { return (secIdx + f) * (TAU / SEC); }

  /* arc length of one section, in metres (cached) */
  var ARC = {};
  function sectionArc(tierKey, secIdx) {
    var key = tierKey + secIdx;
    var v = ARC[key];
    if (v != null) return v;
    var T = TIERS[tierKey];
    var g = tierRing(T, 0.5, 0);
    var a0 = secAngle(secIdx, 0), a1 = secAngle(secIdx, 1);
    var N = 20, len = 0, px = shx(g.rx, a0), pz = shz(g.rz, a0);
    for (var i = 1; i <= N; i++) {
      var a = lerp(a0, a1, i / N);
      var x = shx(g.rx, a), z = shz(g.rz, a);
      len += Math.hypot(x - px, z - pz);
      px = x; pz = z;
    }
    ARC[key] = len;
    return len;
  }

  /* seat geometry is fixed, so it is built once and reused */
  var SEAT = new Map();
  function seatWorld(tierKey, secIdx, row, seat) {
    var key = (tierKey === 'upper' ? 500000 : 0) + secIdx * 1000 + row * 40 + seat;
    var v = SEAT.get(key);
    if (v !== undefined) return v;
    var T = TIERS[tierKey];
    var g = tierRing(T, row / (T.rows - 1), 0);
    var th = secAngle(secIdx, (seat + 0.5) / NSEATS);
    var x = shx(g.rx, th), z = shz(g.rz, th);
    var d = 0.0016;
    var x1 = shx(g.rx, th - d), z1 = shz(g.rz, th - d);
    var x2 = shx(g.rx, th + d), z2 = shz(g.rz, th + d);
    var tl = Math.hypot(x2 - x1, z2 - z1) || 1;
    v = {
      c: [x, g.y, z],
      tan: [(x2 - x1) / tl, 0, (z2 - z1) / tl],
      arc: tl / (2 * d) * ((TAU / SEC) / NSEATS),
      th: th, r: [g.rx, g.rz], y: g.y
    };
    SEAT.set(key, v);
    return v;
  }

  /* ---------------- availability + pricing (deterministic) ---------------- */
  function centreFactor(secIdx) {
    return Math.pow(Math.abs(Math.cos((secIdx + 0.5) * TAU / SEC)), 1.4);
  }
  function sold(tierKey, secIdx, row, seat) {
    var t = TIERS[tierKey];
    var rowF = row / (t.rows - 1);
    var base = tierKey === 'lower' ? 0.30 : 0.20;
    var p = base + 0.20 * centreFactor(secIdx) - 0.10 * rowF;
    return E.hash3(secIdx * 31 + (tierKey === 'upper' ? 977 : 0), row, seat) < p;
  }
  function price(tierKey, secIdx, row) {
    var t = TIERS[tierKey];
    var base = tierKey === 'lower' ? 56 : 32;
    var rowBonus = Math.round((t.rows - 1 - row) * 2.4);
    var secBonus = Math.round(centreFactor(secIdx) * 20);
    return Math.round((base + rowBonus + secBonus) / 2) * 2 - 2;
  }
  var FREE = {};
  function secFree(tierKey, secIdx) {
    var key = tierKey + secIdx;
    var v = FREE[key];
    if (v) return v;
    var t = TIERS[tierKey], n = 0, tot = 0;
    for (var r = 0; r < t.rows; r++) for (var s = 0; s < NSEATS; s++) { tot++; if (!sold(tierKey, secIdx, r, s)) n++; }
    v = { free: n, total: tot };
    FREE[key] = v;
    return v;
  }

  /* ---------------- sky, ground, city ---------------- */
  function horizonY(cam) {
    var p = cam.project([cam.pos[0] + cam.fwd[0] * 9000, cam.pos[1] - 0.001, cam.pos[2] + cam.fwd[2] * 9000]);
    return p ? p.y : cam.h * 0.5;
  }

  var SKY_TOP = '#03050a', SKY_MID = '#080e18', SKY_LOW = '#121a26';
  function paintSky(ctx, cam, w, h, warm) {
    var hy = horizonY(cam);
    var g = ctx.createLinearGradient(0, Math.max(0, hy - h * 1.5), 0, Math.max(hy, h * 0.2));
    g.addColorStop(0, SKY_TOP);
    g.addColorStop(0.42, SKY_MID);
    g.addColorStop(0.80, SKY_LOW);
    g.addColorStop(1, warm ? '#4b3524' : '#1b222c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    /* floodlight spill just above the roof line, kept to a band */
    if (hy > -h * 0.5 && hy < h * 1.5) {
      var bandH = Math.max(60, h * 0.5);
      var y0 = Math.max(0, hy - bandH), y1 = Math.min(h, hy + bandH * 0.4);
      if (y1 > y0) {
        var cx = cam.project([0, 40, 0]);
        var sx = cx ? cx.x : w * 0.5;
        var g2 = ctx.createRadialGradient(sx, hy, 0, sx, hy, Math.max(w * 0.7, bandH));
        g2.addColorStop(0, warm ? 'rgba(255,206,158,0.16)' : 'rgba(200,214,236,0.08)');
        g2.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, y0, w, y1 - y0);
        ctx.clip();
        ctx.fillStyle = g2;
        ctx.fillRect(0, y0, w, y1 - y0);
        ctx.restore();
      }
    }
    return hy;
  }

  var STARS = null;
  function buildStars() {
    var r = E.rng(7), out = [];
    for (var i = 0; i < 420; i++) {
      var a = r() * TAU, el = Math.pow(r(), 1.7) * 0.95 + 0.02, d = 5400;
      out.push([Math.cos(a) * Math.cos(el) * d, Math.sin(el) * d * 0.9 + 180, Math.sin(a) * Math.cos(el) * d, 0.12 + r() * 0.8]);
    }
    return out;
  }
  function paintStars(ctx, cam, hy) {
    if (!STARS) STARS = buildStars();
    for (var i = 0; i < STARS.length; i++) {
      var s = STARS[i];
      var p = cam.project([s[0], s[1], s[2]]);
      if (!p || p.y > hy - 6 || p.x < -4 || p.x > cam.w + 4) continue;
      var a = s[3] * clamp((hy - p.y) / 110, 0, 1);
      ctx.fillStyle = 'rgba(206,220,242,' + (a * 0.55).toFixed(2) + ')';
      var sz = s[3] > 0.9 ? 1.7 : 1;
      ctx.fillRect(p.x, p.y, sz, sz);
    }
  }

  var CITY = null;
  function buildCity() {
    var r = E.rng(21), out = [];
    for (var i = 0; i < 1600; i++) {
      var a = r() * TAU;
      var d = 210 + Math.pow(r(), 0.55) * 900;
      var x = Math.cos(a) * d * 1.32, z = Math.sin(a) * d;
      if (Math.hypot(x / 168, z / 128) < 1.03) continue;
      out.push([x, -1.2 - r() * 1.6, z, 0.2 + r() * 0.8, r() < 0.16 ? 1 : 0]);
    }
    return out;
  }
  function paintCity(ctx, cam) {
    if (!CITY) CITY = buildCity();
    var w = cam.w, h = cam.h;
    for (var i = 0; i < CITY.length; i++) {
      var c = CITY[i];
      var p = cam.project([c[0], c[1], c[2]]);
      if (!p || p.y > h + 4 || p.x < -4 || p.x > w + 4) continue;
      var a = clamp(1 - p.z / 1500, 0, 1) * c[3];
      if (a <= 0.03) continue;
      ctx.fillStyle = c[4] ? 'rgba(255,208,146,' + a.toFixed(2) + ')' : 'rgba(150,178,214,' + (a * 0.7).toFixed(2) + ')';
      var s = clamp(190 / p.z, 0.55, 2.4);
      ctx.fillRect(p.x, p.y, s, s * 0.85);
    }
  }

  /* the ring of plaza lights that hugs the outside of the bowl */
  var PLAZA = null;
  function paintPlazaRing(ctx, cam, w, h) {
    if (!PLAZA) {
      PLAZA = [];
      for (var i = 0; i < 180; i++) {
        var th = i / 180 * TAU;
        PLAZA.push([shx(142, th), 1.2, shz(104, th)]);
      }
    }
    for (var k = 0; k < PLAZA.length; k++) {
      var q = PLAZA[k];
      var p = cam.project(q);
      if (!p || p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) continue;
      var s = clamp(26 / p.z, 0.4, 3);
      ctx.fillStyle = 'rgba(255,214,160,' + (clamp(1 - p.z / 900, 0, 1) * 0.34).toFixed(2) + ')';
      ctx.fillRect(p.x - s * 0.5, p.y - s * 0.5, s, s);
    }
  }

  /* ---------------- pitch ---------------- */
  function arc3(cx, cz, rad, y, a0, a1, steps) {
    var out = [];
    for (var i = 0; i <= steps; i++) {
      var a = lerp(a0, a1, i / steps);
      out.push([cx + Math.cos(a) * rad, y, cz + Math.sin(a) * rad]);
    }
    return out;
  }
  function roundedRing(rx, rz, n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(pt(rx, rz, i / n * TAU));
    return out;
  }

  var APRON_OUT = null, APRON_IN = null;
  function paintApron(ctx, cam) {
    if (!APRON_OUT) { APRON_OUT = roundedRing(76, 56, 56); APRON_IN = roundedRing(69, 50.5, 56); }
    E.fillDirect(ctx, cam, APRON_OUT, 'rgb(15,17,22)');
    E.strokeDirect(ctx, cam, APRON_IN, 'rgba(120,128,140,0.10)', 0.5, true);
  }

  var GRASS = null;
  function pitchBox(cam) {
    var L = PITCH.L / 2, W = PITCH.W / 2;
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    var pts = [[-L, 0, -W], [L, 0, -W], [L, 0, W], [-L, 0, W]];
    for (var i = 0; i < 4; i++) {
      var p = cam.project(pts[i]);
      if (!p) return null;
      if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
    }
    return [x0, y0, x1 - x0, y1 - y0];
  }

  function paintPitch(ctx, cam, opts) {
    var L = PITCH.L, W = PITCH.W;
    var x0 = -L / 2, x1 = L / 2, z0 = -W / 2, z1 = W / 2;
    var stripes = 20;
    for (var i = 0; i < stripes; i++) {
      var xa = lerp(x0, x1, i / stripes), xb = lerp(x0, x1, (i + 1) / stripes);
      var col = i % 2 ? C.pitchB : C.pitchA;
      var lit = 1.06 - Math.pow(Math.abs((xa + xb) * 0.5) / (L * 0.55), 1.6) * 0.30;
      E.fillDirect(ctx, cam, [[xa, 0, z0], [xb, 0, z0], [xb, 0, z1], [xa, 0, z1]],
        E.rgb([col[0] * lit, col[1] * lit, col[2] * lit]));
    }

    var box = pitchBox(cam);
    if (!box) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(box[0], box[1], box[2], box[3]);
    ctx.clip();

    var g1 = ctx.createRadialGradient(box[0] + box[2] * 0.5, box[1] + box[3] * 0.55, 0,
      box[0] + box[2] * 0.5, box[1] + box[3] * 0.55, Math.max(box[2], box[3]) * 0.62);
    g1.addColorStop(0, 'rgba(255,246,214,0.09)');
    g1.addColorStop(0.5, 'rgba(230,240,190,0.03)');
    g1.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g1;
    ctx.fillRect(box[0], box[1], box[2], box[3]);

    if (opts.tex !== false) {
      if (!GRASS) GRASS = ctx.createPattern(E.grassTile(96, 5), 'repeat');
      ctx.globalCompositeOperation = 'soft-light';
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = GRASS;
      ctx.fillRect(box[0], box[1], box[2], box[3]);
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();

    /* markings */
    var lc = 'rgba(232,244,236,0.86)';
    var lw = 0.14;
    function seg(a, b) { E.strokeDirect(ctx, cam, [a, b], lc, lw); }
    seg([x0, 0.01, z0], [x1, 0.01, z0]);
    seg([x0, 0.01, z1], [x1, 0.01, z1]);
    seg([x0, 0.01, z0], [x0, 0.01, z1]);
    seg([x1, 0.01, z0], [x1, 0.01, z1]);
    seg([0, 0.01, z0], [0, 0.01, z1]);
    E.strokeDirect(ctx, cam, arc3(0, 0, 9.15, 0.01, 0, TAU, 40), lc, lw, true);
    E.strokeDirect(ctx, cam, arc3(0, 0, 0.3, 0.01, 0, TAU, 12), 'rgba(232,244,236,0.92)', 0.22, true);
    for (var sgn = -1; sgn <= 1; sgn += 2) {
      var ex = sgn * (L / 2);
      var px = sgn * (L / 2 - 16.5), gx = sgn * (L / 2 - 5.5);
      seg([px, 0.01, -20.16], [ex, 0.01, -20.16]);
      seg([px, 0.01, 20.16], [ex, 0.01, 20.16]);
      seg([px, 0.01, -20.16], [px, 0.01, 20.16]);
      seg([gx, 0.01, -9.16], [ex, 0.01, -9.16]);
      seg([gx, 0.01, 9.16], [ex, 0.01, 9.16]);
      seg([gx, 0.01, -9.16], [gx, 0.01, 9.16]);
      var a0 = sgn > 0 ? Math.PI * 0.735 : -Math.PI * 0.265;
      E.strokeDirect(ctx, cam, arc3(sgn * (L / 2 - 11), 0, 9.15, 0.01, a0, a0 + Math.PI * 0.53, 20), lc, lw);
      var cz = 3.66, gh = 2.44;
      E.strokeDirect(ctx, cam, [[ex, 0, -cz], [ex, gh, -cz], [ex, gh, cz], [ex, 0, cz]], 'rgba(240,248,244,0.95)', 0.13);
      var bx = ex + sgn * 2.1;
      E.strokeDirect(ctx, cam, [[ex, gh, -cz], [bx, 0.2, -cz * 1.7], [bx, 0.2, cz * 1.7], [ex, gh, cz]], 'rgba(196,212,206,0.26)', 0.06);
    }
  }

  /* ============================================================
     shading: every surface uses a small pre-built colour ramp, so a
     shaded facet costs an array index and never allocates.
     ============================================================ */
  var BASES = {};
  function defBase(key, c) { BASES[key] = { c: c, ramps: [] }; }
  defBase('facadeLow', [14, 15, 19]);
  defBase('facadeMid', [30, 28, 30]);
  defBase('facadeTop', [62, 52, 44]);
  defBase('fin', [34, 33, 38]);
  defBase('glass', [120, 96, 70]);
  defBase('roofSoffit', [24, 24, 29]);
  defBase('roofRim', [116, 100, 82]);
  defBase('roofSlab', [40, 39, 44]);
  defBase('conc', [26, 27, 32]);
  defBase('frontWall', [24, 25, 30]);
  defBase('surfL', [58, 72, 72]);
  defBase('surfU', [52, 66, 68]);
  defBase('stepL', [22, 26, 30]);
  defBase('stepU', [20, 24, 28]);
  defBase('seatL', [86, 152, 146]);
  defBase('seatU', [78, 140, 136]);
  defBase('seatWarm', [152, 140, 116]);
  defBase('boardDark', [16, 19, 25]);
  defBase('boardMid', [30, 34, 42]);
  defBase('boardLit', [238, 176, 96]);
  defBase('steel', [56, 58, 66]);
  defBase('lamp', [255, 244, 214]);

  var LEVELS = 16;
  function fogIndex(d) {
    var t = 1 - Math.exp(-Math.pow(Math.max(0, d - 140) / 1250, 1.55));
    var i = (t * 4) | 0;
    return i > 3 ? 3 : i;
  }
  function rampOf(key, fogIdx) {
    var b = BASES[key];
    var r = b.ramps[fogIdx];
    if (r) return r;
    r = [];
    var ft = fogIdx * 0.25;
    for (var i = 0; i < LEVELS; i++) {
      var k = 0.07 + i * 0.082;
      var cr = b.c[0] * k, cg = b.c[1] * k, cb = b.c[2] * k;
      cr += (FOG[0] - cr) * ft; cg += (FOG[1] - cg) * ft; cb += (FOG[2] - cb) * ft;
      r.push(E.lutColor(cr, cg, cb));
    }
    b.ramps[fogIdx] = r;
    return r;
  }
  function col(cam, key, nx, ny, nz, px, py, pz) {
    var L = E.lightLevel(nx, ny, nz, px, py, pz);
    var dx = px - cam.pos[0], dy = py - cam.pos[1], dz = pz - cam.pos[2];
    var f = fogIndex(Math.sqrt(dx * dx + dy * dy + dz * dz));
    var i = (L * 10.5) | 0;
    if (i < 0) i = 0; else if (i >= LEVELS) i = LEVELS - 1;
    return rampOf(key, f)[i];
  }
  /* flat colour for a fixed shade (emissive panels etc.) */
  function flat(cam, c, px, py, pz) {
    var dx = px - cam.pos[0], dy = py - cam.pos[1], dz = pz - cam.pos[2];
    var ft = fogIndex(Math.sqrt(dx * dx + dy * dy + dz * dz)) * 0.25;
    return E.lutColor(c[0] + (FOG[0] - c[0]) * ft, c[1] + (FOG[1] - c[1]) * ft, c[2] + (FOG[2] - c[2]) * ft);
  }

  /* ---------------- projection ---------------- */
  var P0 = [0, 0, 0, 0], P1 = [0, 0, 0, 0], P2 = [0, 0, 0, 0], P3 = [0, 0, 0, 0];

  function qpush(batch, cam, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, fill) {
    if (!cam.projXYZ(ax, ay, az, P0) || P0[2] < 3) return false;
    if (!cam.projXYZ(bx, by, bz, P1) || P1[2] < 3) return false;
    if (!cam.projXYZ(cx, cy, cz, P2) || P2[2] < 3) return false;
    if (!cam.projXYZ(dx, dy, dz, P3) || P3[2] < 3) return false;
    batch.quad(fill, P0[0], P0[1], P1[0], P1[1], P2[0], P2[1], P3[0], P3[1]);
    return true;
  }
  /* a quad that is dropped when it is smaller than a pixel */
  function qpushSmall(batch, cam, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, fill) {
    if (!cam.projXYZ(ax, ay, az, P0) || P0[2] < 3) return false;
    if (!cam.projXYZ(bx, by, bz, P1) || P1[2] < 3) return false;
    if (!cam.projXYZ(cx, cy, cz, P2) || P2[2] < 3) return false;
    if (!cam.projXYZ(dx, dy, dz, P3) || P3[2] < 3) return false;
    var w = Math.abs(P1[0] - P0[0]) + Math.abs(P2[0] - P3[0]);
    var h = Math.abs(P2[1] - P1[1]) + Math.abs(P3[1] - P0[1]);
    if (w < 1.2 && h < 1.2) return false;
    batch.quad(fill, P0[0], P0[1], P1[0], P1[1], P2[0], P2[1], P3[0], P3[1]);
    return true;
  }

  /* cheap facing test: from inside the bowl, the far side of the ring is
     behind the camera, so it never needs projecting */
  var camInside = false, camX = 0, camZ = 0;
  function sliceVisible(th, rx, rz) {
    if (!camInside) return true;
    var ox = Math.cos(th), oz = Math.sin(th);
    var px = shx(rx, th), pz = shz(rz, th);
    return (ox * (camX - px) + oz * (camZ - pz)) < 0.35;
  }
  function bowlNormal(th, tilt) {
    var ox = Math.cos(th), oz = Math.sin(th);
    var l = Math.hypot(ox, oz) || 1;
    return E.norm([ox / l, tilt == null ? 1 : tilt, oz / l]);
  }

  /* ---------------- the bowl ---------------- */
  function drawBowl(ctx, cam, batch, opts, detail) {
    var N = opts.seg;
    camX = cam.pos[0]; camZ = cam.pos[2];
    camInside = Math.hypot(camX, camZ) < 118;
    var TAU_N = TAU / N;

    /* ---- facade ---- */
    batch.reset();
    var fy0 = FACADE.y0, fy1 = FACADE.y1;
    for (var k = 0; k < N; k++) {
      var th0 = k * TAU_N, th1 = (k + 1) * TAU_N;
      if (!sliceVisible(th0 + TAU_N * 0.5, FACADE.r[0], FACADE.r[1])) continue;
      var ax = shx(FACADE.r[0], th0), az = shz(FACADE.r[1], th0);
      var bx = shx(FACADE.r[0], th1), bz = shz(FACADE.r[1], th1);
      var mn = bowlNormal((th0 + th1) * 0.5, 0.25);
      var mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
      qpush(batch, cam, ax, fy0, az, bx, fy0, bz, bx, fy1, bz, ax, fy1, az,
        col(cam, 'facadeLow', mn[0], mn[1], mn[2], mx, fy0, mz));
      /* the lit upper band of the wall */
      var yB = fy1 * 0.55;
      qpush(batch, cam, ax, yB, az, bx, yB, bz, bx, fy1, bz, ax, fy1, az,
        col(cam, 'facadeTop', mn[0], 0.45, mn[2], mx, fy1, mz));
      /* lit bays */
      var litv = E.hash3(k, 9, 1);
      if (litv > 0.55) {
        var gx = shx(FACADE.r[0] - 0.5, th0 + TAU_N * 0.18), gz = shz(FACADE.r[1] - 0.5, th0 + TAU_N * 0.18);
        var hx = shx(FACADE.r[0] - 0.5, th1 - TAU_N * 0.18), hz = shz(FACADE.r[1] - 0.5, th1 - TAU_N * 0.18);
        qpush(batch, cam, gx, fy1 * 0.60, gz, hx, fy1 * 0.60, hz, hx, fy1 * 0.86, hz, gx, fy1 * 0.86, gz,
          E.lutColor(140 + 100 * litv, 108 + 90 * litv, 78 + 70 * litv));
      }
    }
    batch.draw(ctx, opts.seam);

    /* warm wash along the lit inner lip of the roof */
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.beginPath();
    var gN = N;
    for (var gk = 0; gk < gN; gk++) {
      var ga = gk * TAU_N, gb = (gk + 1) * TAU_N;
      var q0x = shx(ROOF.ri[0], ga), q0z = shz(ROOF.ri[1], ga);
      var q1x = shx(ROOF.ri[0], gb), q1z = shz(ROOF.ri[1], gb);
      if (!cam.projXYZ(q0x, ROOF.lip, q0z, P0) || P0[2] < 3) continue;
      if (!cam.projXYZ(q1x, ROOF.lip, q1z, P1) || P1[2] < 3) continue;
      if (!cam.projXYZ(q1x, ROOF.lip + 2.6, q1z, P2) || P2[2] < 3) continue;
      if (!cam.projXYZ(q0x, ROOF.lip + 2.6, q0z, P3) || P3[2] < 3) continue;
      ctx.moveTo(P0[0], P0[1]); ctx.lineTo(P1[0], P1[1]);
      ctx.lineTo(P2[0], P2[1]); ctx.lineTo(P3[0], P3[1]); ctx.closePath();
    }
    ctx.fillStyle = 'rgba(255,226,178,0.11)';
    ctx.fill();
    ctx.restore();

    /* ---- concourse + front wall ---- */
    batch.reset();
    var T1 = TIERS.lower, T2 = TIERS.upper;
    var topY = T1.y0 + (T1.rows - 1) * T1.dy;
    for (k = 0; k < N; k++) {
      th0 = k * TAU_N; th1 = (k + 1) * TAU_N;
      if (!sliceVisible(th0 + TAU_N * 0.5, T1.r1[0], T1.r1[1])) continue;
      var c0x = shx(T1.r1[0], th0), c0z = shz(T1.r1[1], th0);
      var c1x = shx(T1.r1[0], th1), c1z = shz(T1.r1[1], th1);
      var u0x = shx(T2.r0[0], th0), u0z = shz(T2.r0[1], th0);
      var u1x = shx(T2.r0[0], th1), u1z = shz(T2.r0[1], th1);
      var mn3 = bowlNormal((th0 + th1) * 0.5, 0.8);
      qpush(batch, cam, c0x, topY, c0z, c1x, topY, c1z, u1x, T2.y0, u1z, u0x, T2.y0, u0z,
        col(cam, 'conc', -mn3[0], mn3[1], -mn3[2], (c0x + c1x) * 0.5, topY, (c0z + c1z) * 0.5));
      var w0x = shx(T1.r0[0], th0), w0z = shz(T1.r0[1], th0);
      var w1x = shx(T1.r0[0], th1), w1z = shz(T1.r0[1], th1);
      qpush(batch, cam, w0x, 0, w0z, w1x, 0, w1z, w1x, T1.y0, w1z, w0x, T1.y0, w0z,
        col(cam, 'frontWall', -mn3[0], 0.2, -mn3[2], w0x, 0.8, w0z));
      /* the wall from the top of the upper tier up to the roof, so the
         facade never shows through the gap */
      var b0x = shx(T2.r1[0], th0), b0z = shz(T2.r1[1], th0);
      var b1x = shx(T2.r1[0], th1), b1z = shz(T2.r1[1], th1);
      var upY = T2.y0 + (T2.rows - 1) * T2.dy;
      var r0x = shx(ROOF.ri[0], th0), r0z = shz(ROOF.ri[1], th0);
      var r1x = shx(ROOF.ri[0], th1), r1z = shz(ROOF.ri[1], th1);
      qpush(batch, cam, b0x, upY, b0z, b1x, upY, b1z, r1x, ROOF.lip, r1z, r0x, ROOF.lip, r0z,
        col(cam, 'conc', -mn3[0], 0.55, -mn3[2], b0x, upY + 3, b0z));
    }
    batch.draw(ctx, opts.seam);

    /* ---- tiers, upper first then lower ---- */
    paintBoards(ctx, cam, batch, opts);
    drawTier(ctx, cam, batch, 'upper', N, TAU_N, opts, detail);
    drawTier(ctx, cam, batch, 'lower', N, TAU_N, opts, detail);

    /* ---- roof ---- */
    batch.reset();
    var ri = ROOF.ri, ro = ROOF.ro;
    for (k = 0; k < N; k++) {
      th0 = k * TAU_N; th1 = (k + 1) * TAU_N;
      if (!sliceVisible(th0 + TAU_N * 0.5, ri[0], ri[1])) continue;
      var ix0 = shx(ri[0], th0), iz0 = shz(ri[1], th0);
      var ix1 = shx(ri[0], th1), iz1 = shz(ri[1], th1);
      var ox0 = shx(ro[0], th0), oz0 = shz(ro[1], th0);
      var ox1 = shx(ro[0], th1), oz1 = shz(ro[1], th1);
      var mn2 = bowlNormal((th0 + th1) * 0.5, 0.3);
      qpush(batch, cam, ix0, ROOF.lip, iz0, ix1, ROOF.lip, iz1, ox1, ROOF.lip, oz1, ox0, ROOF.lip, oz0,
        col(cam, 'roofSoffit', 0, -1, 0, ix0, ROOF.lip, iz0));
      qpush(batch, cam, ix0, ROOF.lip, iz0, ix1, ROOF.lip, iz1, ix1, ROOF.y, iz1, ix0, ROOF.y, iz0,
        col(cam, 'roofRim', -mn2[0], 0.35, -mn2[2], ix0, ROOF.lip + 1, iz0));
      qpush(batch, cam, ix0, ROOF.y, iz0, ix1, ROOF.y, iz1, ox1, ROOF.y, oz1, ox0, ROOF.y, oz0,
        col(cam, 'roofSlab', 0, 1, 0, ix0, ROOF.y, iz0));
    }
    batch.draw(ctx, opts.seam);

  }

  /* ---- perimeter LED boards: inside the bowl, so they go before the stands ---- */
  function paintBoards(ctx, cam, batch, opts) {
    batch.reset();
    var BL = PITCH.L / 2 + 8, BW = PITCH.W / 2 + 7, by = 1.0;
    var bp = [[-BL, -BW], [BL, -BW], [BL, BW], [-BL, BW]];
    var BSEG = 12;
    for (var i2 = 0; i2 < 4; i2++) {
      var a2 = bp[i2], b2 = bp[(i2 + 1) % 4];
      for (var j = 0; j < BSEG; j++) {
        var t0 = j / BSEG, t1 = (j + 1) / BSEG;
        var pax = lerp(a2[0], b2[0], t0), paz = lerp(a2[1], b2[1], t0);
        var pbx = lerp(a2[0], b2[0], t1), pbz = lerp(a2[1], b2[1], t1);
        var lv = E.hash3(i2 * 40 + j, 7, 3);
        var key = lv > 0.70 ? 'boardLit' : (lv > 0.40 ? 'boardMid' : 'boardDark');
        var nnx = i2 === 0 ? 0 : (i2 === 2 ? 0 : (i2 === 1 ? 1 : -1));
        var nnz = i2 === 0 ? -1 : (i2 === 2 ? 1 : 0);
        var bcx = (pax + pbx) * 0.5, bcz = (paz + pbz) * 0.5;
        var bdx = bcx - cam.pos[0], bdy = by * 0.5 - cam.pos[1], bdz = bcz - cam.pos[2];
        if (bdx * bdx + bdy * bdy + bdz * bdz < 400) continue;
        qpush(batch, cam, pax, 0, paz, pbx, 0, pbz, pbx, by, pbz, pax, by, paz,
          col(cam, key, nnx, 0.2, nnz, bcx, by * 0.5, bcz));
      }
    }
    batch.draw(ctx, opts.seam);
  }

  /* ---- one tier: surface bands, step faces, seat rows ---- */
  function drawTier(ctx, cam, batch, tk, N, TAU_N, opts, detail) {
    var T = TIERS[tk];
    var rows = T.rows;
    var yTop = T.y0 + (rows - 1) * T.dy;
    var surfKey = tk === 'lower' ? 'surfL' : 'surfU';
    var stepKey = tk === 'lower' ? 'stepL' : 'stepU';
    var seatKey = tk === 'lower' ? 'seatL' : 'seatU';
    var isUpper = tk === 'upper';
    var detailTier = detail && detail.tier === tk ? detail : null;

    batch.reset();

    /* the tier surface, in two radial bands */
    for (var band = 0; band < 2; band++) {
      var u0 = band * 0.5, u1 = u0 + 0.5;
      var g0 = tierRing(T, u0, 0), g1 = tierRing(T, u1, 0);
      for (var k = 0; k < N; k++) {
        var th0 = k * TAU_N, th1 = (k + 1) * TAU_N;
        if (!sliceVisible(th0 + TAU_N * 0.5, g0.rx, g0.rz)) continue;
        var mn = bowlNormal((th0 + th1) * 0.5, 0.55);
        qpush(batch, cam,
          shx(g0.rx, th0), g0.y, shz(g0.rz, th0),
          shx(g0.rx, th1), g0.y, shz(g0.rz, th1),
          shx(g1.rx, th1), g1.y, shz(g1.rz, th1),
          shx(g1.rx, th0), g1.y, shz(g1.rz, th0),
          col(cam, surfKey, -mn[0], mn[1], -mn[2], shx(g0.rx, th0), g0.y, shz(g0.rz, th0)));
      }
    }

    /* step faces + seat rows: enough angular groups for the on-screen size */
    var gMid = tierRing(T, 0.5, 0);
    var probe = cam.project([shx(gMid.rx, 0.7), gMid.y, shz(gMid.rz, 0.7)]);
    var groups = probe ? clamp(Math.round(probe.s * 11), 14, N) : 20;
    var seatTone = E.hash3(isUpper ? 5 : 2, 3, 7);
    for (var r = 0; r < rows; r++) {
      var u = r / (rows - 1);
      var g = tierRing(T, u, 0);
      var y = g.y;
      var nx = 0, ny = 0;
      for (var gi = 0; gi < groups; gi++) {
        var a0 = gi / groups * TAU, a1 = (gi + 1) / groups * TAU;
        if (!sliceVisible((a0 + a1) * 0.5, g.rx, g.rz)) continue;
        var x0 = shx(g.rx, a0), z0 = shz(g.rz, a0);
        var x1 = shx(g.rx, a1), z1 = shz(g.rz, a1);
        var mth = (a0 + a1) * 0.5;
        var mn2 = bowlNormal(mth, 0.35);
        var mx = (x0 + x1) * 0.5, mz = (z0 + z1) * 0.5;
        /* riser in front of the row */
        qpushSmall(batch, cam, x0, y - T.dy * 0.55, z0, x1, y - T.dy * 0.55, z1, x1, y + 0.02, z1, x0, y + 0.02, z0,
          col(cam, stepKey, -mn2[0], 0.15, -mn2[2], mx, y - T.dy * 0.3, mz));
        /* the seats themselves */
        var tone = E.hash3(gi, r, isUpper ? 11 : 4) + seatTone * 0.08;
        var sc = col(cam, seatKey, -mn2[0], 0.5, -mn2[2], mx, y + 0.4, mz);
        if (tone > 0.90) sc = col(cam, 'seatWarm', -mn2[0], 0.5, -mn2[2], mx, y + 0.4, mz);
        qpushSmall(batch, cam, x0, y + 0.30, z0, x1, y + 0.30, z1, x1, y + 0.64, z1, x0, y + 0.64, z0, sc);
      }
    }
    batch.draw(ctx, opts.seam);

    /* the block the visitor is looking at gets real seats */
    if (detailTier) {
      var secs = detailTier.sections || [detailTier.sec];
      for (var di = 0; di < secs.length; di++) {
        drawBlockSeats(ctx, cam, batch, tk, detailTier, secs[di], secs[di] === detailTier.sec, opts);
      }
    }
  }

  /* ---- real, individually drawn seats for the chosen block ---- */
  function drawBlockSeats(ctx, cam, batch, tk, detail, secIdx, isMain, opts) {
    var T = TIERS[tk];
    batch.reset();
    for (var r = 0; r < T.rows; r++) {
      for (var s = 0; s < NSEATS; s++) {
        var w = seatWorld(tk, secIdx, r, s);
        var half = w.arc * 0.38;
        var tx = w.tan[0] * half, tz = w.tan[2] * half;
        var isSold = sold(tk, secIdx, r, s);
        var isSel = detail.sel && detail.sel.row === r && detail.sel.seat === s;
        var isHov = detail.hover && detail.hover.row === r && detail.hover.seat === s;
        var fill;
        var cx = w.c[0], cy = w.y, cz = w.c[2];
        var mn = E.norm([-cx, 0.4, -cz]);
        if (isSel) fill = E.lutColor(246, 196, 108);
        else if (isHov && !isSold) fill = E.lutColor(214, 250, 238);
        else if (isSold) fill = E.lutColor(30, 36, 44);
        else fill = col(cam, tk === 'lower' ? 'seatL' : 'seatU', mn[0], mn[1], mn[2], cx, cy + 0.4, cz);
        var ok = qpushSmall(batch, cam, cx - tx, cy + 0.06, cz - tz, cx + tx, cy + 0.06, cz + tz,
          cx + tx, cy + 0.60, cz + tz, cx - tx, cy + 0.60, cz - tz, fill);
        if (ok && isMain && detail.collect) {
          detail.collect.push({
            row: r, seat: s, sold: isSold,
            d: (P0[2] + P1[2] + P2[2] + P3[2]) * 0.25,
            pts: [P0[0], P0[1], P1[0], P1[1], P2[0], P2[1], P3[0], P3[1]]
          });
        }
      }
    }
    batch.draw(ctx, opts.seam > 0 ? 1.1 : 0);
  }

  /* ---- floodlight masts ---- */
  var MASTS = null;
  function paintMasts(ctx, cam, batch, opts) {
    if (!MASTS) {
      MASTS = [];
      for (var i = 0; i < 4; i++) {
        var a = TAU * (i / 4) + TAU / 8;
        MASTS.push([Math.cos(a) * 150, Math.sin(a) * 110]);
      }
    }
    batch.reset();
    for (var m = 0; m < 4; m++) {
      var mx = MASTS[m][0], mz = MASTS[m][1], hy = 64;
      var nn = E.norm([-mx, 0.1, -mz]);
      qpush(batch, cam, mx - 1.1, 0, mz, mx + 1.1, 0, mz, mx + 0.5, hy, mz, mx - 0.5, hy, mz,
        col(cam, 'steel', nn[0], nn[1], nn[2], mx, hy * 0.5, mz));
      var lx = mx + nn[0] * 2.0, lz = mz + nn[2] * 2.0;
      qpush(batch, cam, mx - 3.2, hy - 2.6, mz, mx + 3.2, hy - 2.6, mz, mx + 3.2, hy + 1.9, mz, mx - 3.2, hy + 1.9, mz,
        col(cam, 'steel', nn[0], 0.2, nn[2], mx, hy, mz));
      qpush(batch, cam, lx - 2.9, hy - 2.1, lz, lx + 2.9, hy - 2.1, lz, lx + 2.9, hy + 1.5, lz, lx - 2.9, hy + 1.5, lz,
        E.lutColor(255, 246, 220));
    }
    batch.draw(ctx, 0);

    var spr = E.glowSprite([255, 236, 196], 128);
    for (m = 0; m < 4; m++) {
      var hx = cam.project([MASTS[m][0], 63, MASTS[m][1]]);
      if (!hx) continue;
      E.drawSprite(ctx, spr, hx.x, hx.y, Math.max(16, 42 * hx.s), 0.42 * (opts.cones == null ? 1 : opts.cones));
    }
  }

  /* ---- volumetric cones ---- */
  function paintCones(ctx, cam, strength) {
    if (strength <= 0.02 || !MASTS) return;
    /* from inside the bowl the cones would smear across the stands */
    if (Math.hypot(cam.pos[0], cam.pos[2]) < 145) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var m = 0; m < 4; m++) {
      var mx = MASTS[m][0], mz = MASTS[m][1];
      var apex = cam.project([mx, 64, mz]);
      var foot = cam.project([mx * 0.34, 0, mz * 0.34]);
      if (!apex || !foot) continue;
      var dx = foot.x - apex.x, dy = foot.y - apex.y;
      var len = Math.hypot(dx, dy) || 1;
      var nx = -dy / len, ny = dx / len;
      var wide = len * 0.40;
      var g = ctx.createLinearGradient(apex.x, apex.y, foot.x, foot.y);
      g.addColorStop(0, 'rgba(255,242,214,' + (0.05 * strength).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(255,224,176,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(apex.x, apex.y);
      ctx.lineTo(foot.x + nx * wide, foot.y + ny * wide);
      ctx.lineTo(foot.x - nx * wide, foot.y - ny * wide);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /* ---- atmospheric wash ---- */
  function haze(ctx, cam, w, h, strength) {
    if (strength <= 0.02) return;
    var p = cam.project([0, 4, 0]);
    if (!p) return;
    var r = Math.max(w, h) * 0.8;
    var g = ctx.createRadialGradient(p.x, p.y - h * 0.05, 0, p.x, p.y - h * 0.05, r);
    g.addColorStop(0, 'rgba(255,230,190,' + (0.075 * strength).toFixed(3) + ')');
    g.addColorStop(0.35, 'rgba(255,210,156,' + (0.03 * strength).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(255,200,140,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  /* ---------------- public draw entry point ---------------- */
  function render(ctx, cam, batch, w, h, opts) {
    opts = opts || {};
    ctx.clearRect(0, 0, w, h);
    var hy = paintSky(ctx, cam, w, h, opts.warm);
    /* from inside the bowl the skyline is behind the stands: skip it */
    if (opts.city !== false && Math.hypot(cam.pos[0], cam.pos[2]) > 118) {
      paintStars(ctx, cam, hy);
      paintCity(ctx, cam);
      paintPlazaRing(ctx, cam, w, h);
    }
    paintApron(ctx, cam);
    paintPitch(ctx, cam, opts);
    /* masts stand outside the bowl, so they go behind it */
    paintMasts(ctx, cam, batch, opts);
    drawBowl(ctx, cam, batch, opts, opts.detail);
    paintCones(ctx, cam, opts.cones == null ? 1 : opts.cones);
    haze(ctx, cam, w, h, opts.haze == null ? 1 : opts.haze);
  }

  function sectionPoint(tierKey, secIdx, u, f) {
    var T = TIERS[tierKey];
    var g = tierRing(T, u, 0);
    var th = secAngle(secIdx, f == null ? 0.5 : f);
    return { x: shx(g.rx, th), z: shz(g.rz, th), y: g.y, rx: g.rx, rz: g.rz, th: th };
  }

  global.SCENE = {
    PITCH: PITCH, SEC: SEC, NSEATS: NSEATS, TIERS: TIERS, C: C, FOG: FOG, SHAPE_E: SHAPE_E,
    seatWorld: seatWorld, sold: sold, price: price, secFree: secFree, centreFactor: centreFactor,
    secAngle: secAngle, sectionArc: sectionArc, sectionPoint: sectionPoint,
    pt: pt, shx: shx, shz: shz, tierRing: tierRing, render: render
  };
})(window);
