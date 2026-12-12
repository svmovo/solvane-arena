/* ============================================================
   Solvane Arena - the stadium, modelled once and drawn from any camera
   ============================================================ */
(function (global) {
  'use strict';

  var E = global.ENG;
  var TAU = E.TAU;
  var clamp = E.clamp, lerp = E.lerp, mix = E.mix;

  /* ---------------- dimensions (metres) ---------------- */
  var PITCH = { L: 105, W: 68 };
  var SEC = 12;            // sections around the bowl, per tier
  var NSEATS = 26;         // seats in a row
  var TIERS = {
    lower: { key: 'lower', rows: 14, y0: 1.4, dy: 0.86, r0: [63, 45], r1: [85, 61], label: 'Lower bowl' },
    upper: { key: 'upper', rows: 14, y0: 16.4, dy: 0.88, r0: [87, 62], r1: [111, 79], label: 'Upper tier' }
  };
  var FACADE = { r: [126, 91], y0: 0, y1: 38 };
  var ROOF = { ri: [117, 85], ro: [132, 97], y: 43.5, lip: 38.4 };

  var FOG = [7, 10, 16];

  /* ---------------- palette ---------------- */
  var C = {
    pitchA: [30, 88, 50],
    pitchB: [38, 106, 61],
    line: [214, 232, 218],
    seatFree: [88, 214, 162],
    seatTaken: [33, 38, 47],
    seatSel: [242, 190, 104],
    seatHover: [232, 246, 240],
    conc: [13, 15, 21],
    roof: [17, 19, 26],
    amber: [238, 178, 96],
    glass: [188, 142, 92],
    apron: [16, 19, 24]
  };

  /* ---------------- helpers ---------------- */
  function tierPt(T, u, th) {
    var rx = lerp(T.r0[0], T.r1[0], u);
    var rz = lerp(T.r0[1], T.r1[1], u);
    var y = T.y0 + u * (T.rows - 1) * T.dy;
    return [rx * Math.cos(th), y, rz * Math.sin(th)];
  }
  function tierRing(T, u, th) {
    var rx = lerp(T.r0[0], T.r1[0], u);
    var rz = lerp(T.r0[1], T.r1[1], u);
    var y = T.y0 + u * (T.rows - 1) * T.dy;
    return { rx: rx, rz: rz, y: y };
  }
  function secAngle(secIdx, f) {
    var span = TAU / SEC;
    return (secIdx + f) * span;
  }

  function seatWorld(tierKey, secIdx, row, seat) {
    var T = TIERS[tierKey];
    var u = row / (T.rows - 1);
    var g = tierRing(T, u, 0);
    var span = TAU / SEC;
    var th = secAngle(secIdx, (seat + 0.5) / NSEATS);
    var rx = g.rx, rz = g.rz, y = g.y;
    var c = [rx * Math.cos(th), y, rz * Math.sin(th)];
    var tx = -rx * Math.sin(th), tz = rz * Math.cos(th);
    var tl = Math.hypot(tx, tz);
    var tan = [tx / tl, 0, tz / tl];
    var arcPerSeat = tl * (span / NSEATS);
    return { c: c, tan: tan, arc: arcPerSeat, th: th, r: [rx, rz], y: y };
  }

  /* ---------------- availability + pricing (deterministic) ---------------- */
  function centreFactor(secIdx) {
    // 1 at the middle of a side, 0 at the corners
    var f = Math.abs(Math.cos((secIdx + 0.5) * TAU / SEC));
    return Math.pow(f, 1.4);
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
  function secFree(tierKey, secIdx) {
    var t = TIERS[tierKey], n = 0, tot = 0;
    for (var r = 0; r < t.rows; r++) for (var s = 0; s < NSEATS; s++) { tot++; if (!sold(tierKey, secIdx, r, s)) n++; }
    return { free: n, total: tot };
  }

  /* ---------------- sky + ground ---------------- */
  function horizonY(cam) {
    var p = cam.project([cam.pos[0] + cam.fwd[0] * 9000, cam.pos[1] - 0.001, cam.pos[2] + cam.fwd[2] * 9000]);
    if (p) return p.y;
    return cam.h * 0.5;
  }

  function paintSky(ctx, cam, w, h, warm) {
    var hy = horizonY(cam);
    var top = Math.min(hy - 10, h * 0.9);
    var g = ctx.createLinearGradient(0, Math.min(0, hy - h * 1.4), 0, Math.max(hy, h * 0.2));
    g.addColorStop(0, '#04060b');
    g.addColorStop(0.45, '#080d16');
    g.addColorStop(0.78, warm ? '#1d1a20' : '#0d131c');
    g.addColorStop(1, warm ? '#4a3524' : '#151a22');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // ground haze below the horizon
    if (hy < h) {
      var g2 = ctx.createLinearGradient(0, hy, 0, h);
      g2.addColorStop(0, warm ? 'rgba(60,40,26,0.55)' : 'rgba(18,22,30,0.9)');
      g2.addColorStop(0.4, 'rgba(8,10,15,0.95)');
      g2.addColorStop(1, 'rgba(4,5,8,1)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, Math.max(0, hy), w, h - Math.max(0, hy));
    }
    return hy;
  }

  var STARS = null;
  function buildStars() {
    var r = E.rng(7), out = [];
    for (var i = 0; i < 420; i++) {
      var a = r() * TAU, el = Math.pow(r(), 1.6) * 0.9 + 0.03;
      var d = 5200;
      out.push([Math.cos(a) * Math.cos(el) * d, Math.sin(el) * d * 0.85 + 200, Math.sin(a) * Math.cos(el) * d, 0.25 + r() * 0.75]);
    }
    return out;
  }
  function paintStars(ctx, cam, hy) {
    if (!STARS) STARS = buildStars();
    for (var i = 0; i < STARS.length; i++) {
      var s = STARS[i];
      var p = cam.project([s[0], s[1], s[2]]);
      if (!p || p.y > hy - 4) continue;
      var a = s[3] * E.clamp((hy - p.y) / 90, 0, 1);
      ctx.fillStyle = 'rgba(214,226,244,' + (a * 0.7).toFixed(3) + ')';
      var sz = s[3] > 0.85 ? 1.6 : 1;
      ctx.fillRect(p.x, p.y, sz, sz);
    }
  }

  var CITY = null;
  function buildCity() {
    var r = E.rng(21), out = [];
    for (var i = 0; i < 2000; i++) {
      var a = r() * TAU;
      var d = 175 + Math.pow(r(), 0.7) * 720;
      var x = Math.cos(a) * d * 1.35, z = Math.sin(a) * d;
      // keep the bowl footprint clear
      var e = Math.hypot(x / 150, z / 115);
      if (e < 1.02) continue;
      out.push([x, -1.5, z, 0.25 + r() * 0.75, r() < 0.18 ? 1 : 0]);
    }
    return out;
  }
  function paintCity(ctx, cam) {
    if (!CITY) CITY = buildCity();
    ctx.save();
    for (var i = 0; i < CITY.length; i++) {
      var c = CITY[i];
      var p = cam.project([c[0], c[1], c[2]]);
      if (!p || p.y > cam.h + 4) continue;
      var a = clamp(1 - p.z / 1200, 0, 1) * c[3] * 1.05;
      if (a <= 0.02) continue;
      ctx.fillStyle = c[4] ? 'rgba(255,206,140,' + a.toFixed(3) + ')' : 'rgba(168,196,226,' + (a * 0.8).toFixed(3) + ')';
      var s = clamp(160 / p.z, 0.6, 2.4);
      ctx.fillRect(p.x, p.y, s, s * 0.9);
    }
    ctx.restore();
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

  function paintApron(ctx, cam) {
    var pts = [], N = 48;
    for (var i = 0; i < N; i++) {
      var a = i / N * TAU;
      pts.push([Math.cos(a) * 74, -0.04, Math.sin(a) * 55]);
    }
    E.fillDirect(ctx, cam, pts, E.rgba(C.apron, 1));
    var rim = [];
    for (var j = 0; j < N; j++) {
      var b = j / N * TAU;
      rim.push([Math.cos(b) * 67, -0.02, Math.sin(b) * 49]);
    }
    E.strokeDirect(ctx, cam, rim, 'rgba(150,160,170,0.10)', 0.5, true);
  }

  function paintPitch(ctx, cam) {
    var L = PITCH.L, W = PITCH.W;
    var x0 = -L / 2, x1 = L / 2, z0 = -W / 2, z1 = W / 2;
    var stripes = 18;
    for (var i = 0; i < stripes; i++) {
      var xa = lerp(x0, x1, i / stripes), xb = lerp(x0, x1, (i + 1) / stripes);
      var col = i % 2 ? C.pitchB : C.pitchA;
      E.fillDirect(ctx, cam, [[xa, 0, z0], [xb, 0, z0], [xb, 0, z1], [xa, 0, z1]], E.rgba(col, 1));
    }
    var lc = 'rgba(226,240,230,0.8)';
    var lw = 0.13;
    function seg(a, b) { E.strokeDirect(ctx, cam, [a, b], lc, lw); }
    seg([x0, 0.01, z0], [x1, 0.01, z0]);
    seg([x0, 0.01, z1], [x1, 0.01, z1]);
    seg([x0, 0.01, z0], [x0, 0.01, z1]);
    seg([x1, 0.01, z0], [x1, 0.01, z1]);
    seg([0, 0.01, z0], [0, 0.01, z1]);
    var cc = arc3(0, 0, 9.15, 0.01, 0, TAU, 44);
    E.strokeDirect(ctx, cam, cc, lc, lw, true);
    E.strokeDirect(ctx, cam, arc3(0, 0, 0.28, 0.01, 0, TAU, 12), 'rgba(226,240,230,0.85)', 0.2, true);
    [-1, 1].forEach(function (sgn) {
      var ex = sgn * (L / 2);
      var px = sgn * (L / 2 - 16.5), gx = sgn * (L / 2 - 5.5);
      seg([px, 0.01, -20.16], [ex, 0.01, -20.16]);
      seg([px, 0.01, 20.16], [ex, 0.01, 20.16]);
      seg([px, 0.01, -20.16], [px, 0.01, 20.16]);
      seg([gx, 0.01, -9.16], [ex, 0.01, -9.16]);
      seg([gx, 0.01, 9.16], [ex, 0.01, 9.16]);
      seg([gx, 0.01, -9.16], [gx, 0.01, 9.16]);
      var a0 = sgn > 0 ? Math.PI * 0.74 : -Math.PI * 0.26;
      E.strokeDirect(ctx, cam, arc3(sgn * (L / 2 - 11), 0, 9.15, 0.01, a0, a0 + Math.PI * 0.52, 26), lc, lw);
      var cz = 3.66, gh = 2.44;
      var gline = 'rgba(236,244,240,0.92)';
      seg([ex, 0, -cz], [ex, gh, -cz]);
      seg([ex, 0, cz], [ex, gh, cz]);
      seg([ex, gh, -cz], [ex, gh, cz]);
      var bx = ex + sgn * 1.9;
      E.strokeDirect(ctx, cam, [[ex, gh, -cz], [bx, 0.2, -cz * 1.6], [bx, 0.2, cz * 1.6], [ex, gh, cz]], 'rgba(200,214,210,0.3)', 0.06);
    });
  }

  /* perimeter LED boards: split into short segments so depth sorting stays sane */
  function paintBoards(ctx, buf, cam) {
    var L = PITCH.L / 2 + 6.5, W = PITCH.W / 2 + 5.5, y = 0.95;
    var pts = [[-L, -W], [L, -W], [L, W], [-L, W]];
    var SEG = 12;
    for (var i = 0; i < 4; i++) {
      var a = pts[i], b = pts[(i + 1) % 4];
      for (var k = 0; k < SEG; k++) {
        var t0 = k / SEG, t1 = (k + 1) / SEG;
        var ax = lerp(a[0], b[0], t0), az = lerp(a[1], b[1], t0);
        var bx = lerp(a[0], b[0], t1), bz = lerp(a[1], b[1], t1);
        E.poly(ctx, buf, cam,
          [[ax, 0, az], [bx, 0, bz], [bx, y, bz], [ax, y, az]],
          'rgba(12,14,19,0.97)', { stroke: 'rgba(232,180,104,0.45)', lw: 1 });
      }
    }
  }

  /* ---------------- bowl ---------------- */
  function secFill(tierKey, secIdx) {
    var s = secFree(tierKey, secIdx);
    var ratio = s.free / s.total;
    if (ratio < 0.02) return [26, 30, 36];
    if (ratio < 0.16) return [150, 88, 52];
    if (ratio < 0.38) return [120, 120, 66];
    return [34, 92, 88];
  }

  function paintBowl(ctx, buf, cam, opts) {
    opts = opts || {};
    var detail = opts.detail || null;
    var span = TAU / SEC;
    var gap = span * 0.010;
    var s, a0, a1, b, ba, bb;

    /* ---- outer shell: facade wall with lit bays + roof ---- */
    for (s = 0; s < SEC; s++) {
      a0 = secAngle(s, 0) + gap * 0.3; a1 = secAngle(s, 1) - gap * 0.3;
      var bays = 9;
      for (b = 0; b < bays; b++) {
        ba = lerp(a0, a1, b / bays); bb = lerp(a0, a1, (b + 1) / bays);
        var lit = E.hash3(s, b, 3);
        var col, alpha = 1;
        if (lit > 0.40) {
          col = mix(C.glass, [255, 224, 176], lit * 0.45);
          alpha = 0.30 + lit * 0.38;
        } else {
          col = [27, 28, 34];
        }
        E.poly(ctx, buf, cam, [
          [FACADE.r[0] * Math.cos(ba), FACADE.y0, FACADE.r[1] * Math.sin(ba)],
          [FACADE.r[0] * Math.cos(bb), FACADE.y0, FACADE.r[1] * Math.sin(bb)],
          [FACADE.r[0] * Math.cos(bb), FACADE.y1, FACADE.r[1] * Math.sin(bb)],
          [FACADE.r[0] * Math.cos(ba), FACADE.y1, FACADE.r[1] * Math.sin(ba)]
        ], E.rgba(col, alpha));
      }

      var ra0 = secAngle(s, 0) + gap * 0.2, ra1 = secAngle(s, 1) - gap * 0.2;
      var ri = ROOF.ri, ro = ROOF.ro;
      // roof underside (soffit) - seen from inside the bowl
      E.poly(ctx, buf, cam, [
        [ri[0] * Math.cos(ra0), ROOF.lip, ri[1] * Math.sin(ra0)],
        [ri[0] * Math.cos(ra1), ROOF.lip, ri[1] * Math.sin(ra1)],
        [ro[0] * Math.cos(ra1), ROOF.lip, ro[1] * Math.sin(ra1)],
        [ro[0] * Math.cos(ra0), ROOF.lip, ro[1] * Math.sin(ra0)]
      ], 'rgba(12,13,17,1)', { bias: 1.2 });
      // roof slab, seen from above
      var shade = 0.75 + 0.25 * E.hash3(s, 1, 9);
      E.poly(ctx, buf, cam, [
        [ri[0] * Math.cos(ra0), ROOF.y, ri[1] * Math.sin(ra0)],
        [ri[0] * Math.cos(ra1), ROOF.y, ri[1] * Math.sin(ra1)],
        [ro[0] * Math.cos(ra1), ROOF.y, ro[1] * Math.sin(ra1)],
        [ro[0] * Math.cos(ra0), ROOF.y, ro[1] * Math.sin(ra0)]
      ], E.rgba(mix(C.roof, [46, 44, 46], 0.5 * shade), 1), { bias: -1.2 });
      // inner lip of the roof, catching the floodlights
      E.poly(ctx, buf, cam, [
        [ri[0] * Math.cos(ra0), ROOF.lip, ri[1] * Math.sin(ra0)],
        [ri[0] * Math.cos(ra1), ROOF.lip, ri[1] * Math.sin(ra1)],
        [ri[0] * Math.cos(ra1), ROOF.y, ri[1] * Math.sin(ra1)],
        [ri[0] * Math.cos(ra0), ROOF.y, ri[1] * Math.sin(ra0)]
      ], 'rgba(226,198,158,0.30)');
    }

    /* ---- concourse band + front wall ---- */
    for (s = 0; s < SEC; s++) {
      var c0 = secAngle(s, 0) + gap * 0.4, c1 = secAngle(s, 1) - gap * 0.4;
      var T1 = TIERS.lower, T2 = TIERS.upper;
      var topY = T1.y0 + (T1.rows - 1) * T1.dy;
      E.poly(ctx, buf, cam, [
        [T1.r1[0] * Math.cos(c0), topY, T1.r1[1] * Math.sin(c0)],
        [T1.r1[0] * Math.cos(c1), topY, T1.r1[1] * Math.sin(c1)],
        [T2.r0[0] * Math.cos(c1), T2.y0, T2.r0[1] * Math.sin(c1)],
        [T2.r0[0] * Math.cos(c0), T2.y0, T2.r0[1] * Math.sin(c0)]
      ], 'rgba(15,16,21,1)');
      E.poly(ctx, buf, cam, [
        [T1.r0[0] * Math.cos(c0), 0, T1.r0[1] * Math.sin(c0)],
        [T1.r0[0] * Math.cos(c1), 0, T1.r0[1] * Math.sin(c1)],
        [T1.r0[0] * Math.cos(c1), T1.y0, T1.r0[1] * Math.sin(c1)],
        [T1.r0[0] * Math.cos(c0), T1.y0, T1.r0[1] * Math.sin(c0)]
      ], 'rgba(10,11,15,1)');
    }

    /* ---- tiers ---- */
    ['upper', 'lower'].forEach(function (tk) {
      var T = TIERS[tk];
      for (var s3 = 0; s3 < SEC; s3++) {
        var a = secAngle(s3, 0) + gap, b2 = secAngle(s3, 1) - gap;
        var isActive = detail && detail.tier === tk && detail.sec === s3;
        var isNeighbour = detail && detail.tier === tk && Math.abs(detail.sec - s3) === 1;

        if (detail && (isActive || isNeighbour)) {
          for (var r = 0; r < T.rows; r++) {
            var u0 = r / (T.rows - 1), u1 = Math.min(1, (r + 1) / (T.rows - 1));
            var g0 = tierRing(T, u0, 0), g1 = tierRing(T, u1, 0);
            // step tread
            E.poly(ctx, buf, cam, [
              [g0.rx * Math.cos(a), g0.y, g0.rz * Math.sin(a)],
              [g0.rx * Math.cos(b2), g0.y, g0.rz * Math.sin(b2)],
              [g1.rx * Math.cos(b2), g0.y, g1.rz * Math.sin(b2)],
              [g1.rx * Math.cos(a), g0.y, g1.rz * Math.sin(a)]
            ], 'rgba(24,26,33,1)', { bias: -1.4 });
            // riser behind the row
            E.poly(ctx, buf, cam, [
              [g1.rx * Math.cos(a), g0.y, g1.rz * Math.sin(a)],
              [g1.rx * Math.cos(b2), g0.y, g1.rz * Math.sin(b2)],
              [g1.rx * Math.cos(b2), g1.y, g1.rz * Math.sin(b2)],
              [g1.rx * Math.cos(a), g1.y, g1.rz * Math.sin(a)]
            ], 'rgba(15,17,22,1)', { bias: -1.4 });
            if (isActive) paintSeatRow(ctx, buf, cam, tk, s3, r, detail);
            else paintDeadRow(ctx, buf, cam, tk, s3, r);
          }
          // side walls of the block, so the gap does not show the facade behind
          var yTop = T.y0 + (T.rows - 1) * T.dy;
          [a, b2].forEach(function (edgeTh) {
            E.poly(ctx, buf, cam, [
              [T.r0[0] * Math.cos(edgeTh), T.y0 - 0.2, T.r0[1] * Math.sin(edgeTh)],
              [T.r1[0] * Math.cos(edgeTh), yTop, T.r1[1] * Math.sin(edgeTh)],
              [T.r1[0] * Math.cos(edgeTh), yTop + 1.2, T.r1[1] * Math.sin(edgeTh)],
              [T.r0[0] * Math.cos(edgeTh), T.y0 + 0.6, T.r0[1] * Math.sin(edgeTh)]
            ], 'rgba(11,13,17,1)', { bias: -2.2 });
          });
        } else {
          var f = secFill(tk, s3);
          var thc = secAngle(s3, 0.5);
          var pcx = T.r0[0] * Math.cos(thc), pcz = T.r0[1] * Math.sin(thc);
          var vx = cam.pos[0] - pcx, vz = cam.pos[2] - pcz;
          var vl = Math.hypot(vx, vz) || 1;
          var facing = (Math.cos(thc) * vx / vl + Math.sin(thc) * vz / vl) * 0.5 + 0.5;
          var bright = 0.66 + 0.52 * facing;
          for (var band = 0; band < 3; band++) {
            var uA = band / 3, uB = (band + 1) / 3;
            var bA = tierRing(T, uA, 0), bB = tierRing(T, uB, 0);
            var bshade = bright * (0.80 + 0.13 * band);
            E.poly(ctx, buf, cam, [
              [bA.rx * Math.cos(a), bA.y, bA.rz * Math.sin(a)],
              [bA.rx * Math.cos(b2), bA.y, bA.rz * Math.sin(b2)],
              [bB.rx * Math.cos(b2), bB.y, bB.rz * Math.sin(b2)],
              [bB.rx * Math.cos(a), bB.y, bB.rz * Math.sin(a)]
            ], E.rgba([clamp(f[0] * bshade, 0, 255), clamp(f[1] * bshade, 0, 255), clamp(f[2] * bshade, 0, 255)], 1));
          }
          var gB = tierRing(T, 1, 0);
          // rows read as lines of seats
          for (var rr = 1; rr < T.rows - 1; rr += 2) {
            var uu = rr / (T.rows - 1);
            var gg = tierRing(T, uu, 0);
            var pts = [];
            for (var k = 0; k <= 4; k++) {
              var th = lerp(a, b2, k / 4);
              pts.push([gg.rx * Math.cos(th), gg.y - 0.12, gg.rz * Math.sin(th)]);
            }
            E.polyline(ctx, buf, cam, pts, 'rgba(0,0,0,0.30)', 0.35);
          }
          // crown of the tier
          var gT = tierRing(T, 1, 0);
          var crown = [];
          for (var k2 = 0; k2 <= 4; k2++) {
            var th2 = lerp(a, b2, k2 / 4);
            crown.push([gT.rx * Math.cos(th2), gT.y + 0.5, gT.rz * Math.sin(th2)]);
          }
          E.polyline(ctx, buf, cam, crown, 'rgba(214,226,232,0.16)', 0.3);
        }
        // section divider
        E.line(ctx, buf, cam,
          [T.r0[0] * Math.cos(secAngle(s3, 0)), T.y0, T.r0[1] * Math.sin(secAngle(s3, 0))],
          [T.r1[0] * Math.cos(secAngle(s3, 0)), T.y0 + (T.rows - 1) * T.dy, T.r1[1] * Math.sin(secAngle(s3, 0))],
          'rgba(150,170,180,0.14)', 0.3);
      }
    });

    /* ---- floodlight masts ---- */
    for (var mi = 0; mi < 4; mi++) {
      var ma = TAU * (mi / 4) + TAU / 8;
      var mx = Math.cos(ma) * 135, mz = Math.sin(ma) * 99;
      E.line(ctx, buf, cam, [mx, 0, mz], [mx, 62, mz], 'rgba(86,88,96,0.8)', 1.1);
      var head = cam.project([mx, 62, mz]);
      if (head) E.glow(ctx, head.x, head.y, Math.max(20, 40 * head.s), [255, 228, 180], 0.55);
    }
  }

  function paintSeatRow(ctx, buf, cam, tk, secIdx, row, detail) {
    var T = TIERS[tk];
    for (var s = 0; s < NSEATS; s++) {
      var w = seatWorld(tk, secIdx, row, s);
      var half = w.arc * 0.39;
      var hgt = 0.62;
      var tx = w.tan[0] * half, tz = w.tan[2] * half;
      var isSold = sold(tk, secIdx, row, s);
      var isSel = detail.sel && detail.sel.row === row && detail.sel.seat === s;
      var isHov = detail.hover && detail.hover.row === row && detail.hover.seat === s;
      var col;
      if (isSel) col = C.seatSel;
      else if (isHov && !isSold) col = C.seatHover;
      else if (isSold) col = C.seatTaken;
      else col = C.seatFree;
      var alpha = isSold ? 0.85 : 1;
      var it = E.poly(ctx, buf, cam, [
        [w.c[0] - tx, w.y + 0.04, w.c[2] - tz],
        [w.c[0] + tx, w.y + 0.04, w.c[2] + tz],
        [w.c[0] + tx, w.y + hgt, w.c[2] + tz],
        [w.c[0] - tx, w.y + hgt, w.c[2] - tz]
      ], E.rgba(col, alpha), isSel ? { stroke: 'rgba(255,236,200,0.95)', lw: 1.5 } : null);
      if (it && detail.collect) {
        detail.collect.push({ row: row, seat: s, sold: isSold, d: it.d, pts: it.pts.slice() });
      }
    }
  }

  function paintDeadRow(ctx, buf, cam, tk, secIdx, row) {
    var T = TIERS[tk];
    var a0 = secAngle(secIdx, 0) + 0.004, a1 = secAngle(secIdx, 1) - 0.004;
    var u = row / (T.rows - 1);
    var g = tierRing(T, u, 0);
    E.poly(ctx, buf, cam, [
      [g.rx * Math.cos(a0), g.y, g.rz * Math.sin(a0)],
      [g.rx * Math.cos(a1), g.y, g.rz * Math.sin(a1)],
      [g.rx * Math.cos(a1), g.y + 0.46, g.rz * Math.sin(a1)],
      [g.rx * Math.cos(a0), g.y + 0.46, g.rz * Math.sin(a0)]
    ], 'rgba(30,34,42,0.9)');
  }

  /* ---------------- floodlight haze (screen space) ---------------- */
  function haze(ctx, cam, w, h, strength) {
    var p = cam.project([0, 0, 0]);
    if (!p) return;
    var r = Math.max(w, h) * 0.75;
    var g = ctx.createRadialGradient(p.x, p.y - h * 0.06, 0, p.x, p.y - h * 0.06, r);
    g.addColorStop(0, 'rgba(255,226,180,' + (0.16 * strength).toFixed(3) + ')');
    g.addColorStop(0.35, 'rgba(255,206,150,' + (0.07 * strength).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(255,200,140,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  /* ---------------- public draw entry points ---------------- */
  function render(ctx, cam, buf, w, h, opts) {
    ctx.clearRect(0, 0, w, h);
    var hy = paintSky(ctx, cam, w, h, opts.warm);
    paintStars(ctx, cam, hy);
    paintCity(ctx, cam);
    paintApron(ctx, cam);
    paintPitch(ctx, cam);
    paintBoards(ctx, buf, cam);
    paintBowl(ctx, buf, cam, opts);
    E.sortAndDraw(ctx, buf, opts);
    haze(ctx, cam, w, h, opts.haze == null ? 1 : opts.haze);
  }

  global.SCENE = {
    PITCH: PITCH, SEC: SEC, NSEATS: NSEATS, TIERS: TIERS, C: C,
    seatWorld: seatWorld, sold: sold, price: price, secFree: secFree, centreFactor: centreFactor,
    secAngle: secAngle, render: render, tierRing: tierRing
  };
})(window);
