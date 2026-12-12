/* ============================================================
   Solvane Arena - tiny 3D engine on canvas 2D
   No dependencies, no build step. Classic script (works on file://)

   v2: physically-flavoured shading (four floodlights + sky ambient +
   pitch bounce), per-face fog, gradient fills, screen-space seam
   closing for clean anti-aliased edges, batched fills, two-stage bloom.
   ============================================================ */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

  /* ---------------- math ---------------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  function spow(v, e) { return v < 0 ? -Math.pow(-v, e) : Math.pow(v, e); }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function norm(a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function vlerp(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  function mix(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }

  /* exponential smoothing that behaves the same at any frame rate */
  function damp(cur, tgt, lambda, dt) { return tgt + (cur - tgt) * Math.exp(-lambda * dt); }
  function dampAngle(cur, tgt, lambda, dt) {
    var d = ((tgt - cur + Math.PI) % TAU + TAU) % TAU - Math.PI;
    return cur + d * (1 - Math.exp(-lambda * dt));
  }

  /* ---------------- colour ---------------- */
  function rgba(c, a) {
    return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + (a == null ? 1 : a).toFixed(3) + ')';
  }
  function rgb(c) { return 'rgb(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ')'; }
  function mixc(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  function scalec(c, s) { return [c[0] * s, c[1] * s, c[2] * s]; }
  function clampi(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }
  function clampc(c) { return [clampi(c[0]), clampi(c[1]), clampi(c[2])]; }

  /* ---------------- lighting rig ---------------- */
  /* four floodlight banks on the masts, aimed at the pitch, plus a cool
     sky ambient and a green bounce off the turf. */
  var LIGHTS = [
    { p: [148, 68, 108], cr: 1.00, cg: 0.955, cb: 0.870, i: 1.05 },
    { p: [-148, 68, -108], cr: 1.00, cg: 0.960, cb: 0.885, i: 1.05 },
    { p: [-148, 68, 108], cr: 0.82, cg: 0.900, cb: 1.000, i: 0.72 },
    { p: [148, 68, -108], cr: 1.00, cg: 0.900, cb: 0.790, i: 0.72 }
  ];
  var AMB = [0.150, 0.165, 0.215];      /* sky ambient multiplier */
  var BOUNCE = [0.055, 0.115, 0.070];   /* turf bounce, applied to down-facing normals */
  var LIGHT_FALLOFF = 215;              /* metres, half-power distance */

  /* lit(): returns the shaded colour of a surface.  Writes into OUT. */
  var OUT = [0, 0, 0];
  function lit(nx, ny, nz, px, py, pz, br, bg, bb, out) {
    out = out || OUT;
    var lr = AMB[0], lg = AMB[1], lb = AMB[2];
    for (var i = 0; i < 4; i++) {
      var L = LIGHTS[i];
      var dx = L.p[0] - px, dy = L.p[1] - py, dz = L.p[2] - pz;
      var d2 = dx * dx + dy * dy + dz * dz;
      var ndl = (nx * dx + ny * dy + nz * dz) / Math.sqrt(d2);
      if (ndl <= 0) continue;
      var k = ndl * L.i / (1 + d2 / (LIGHT_FALLOFF * LIGHT_FALLOFF));
      lr += k * L.cr; lg += k * L.cg; lb += k * L.cb;
    }
    /* turf bounce for surfaces that look down at the pitch */
    if (ny < 0) {
      var b = -ny * 0.9;
      lr += BOUNCE[0] * b; lg += BOUNCE[1] * b; lb += BOUNCE[2] * b;
    }
    out[0] = br * lr; out[1] = bg * lg; out[2] = bb * lb;
    return out;
  }

  /* distance haze, mixed toward the horizon colour */
  function fogMix(c, dist, fog, near, far, out) {
    var t = 1 - Math.exp(-Math.pow(Math.max(0, dist - near) / far, 1.55));
    if (t > 0.985) t = 0.985;
    out = out || OUT;
    out[0] = c[0] + (fog[0] - c[0]) * t;
    out[1] = c[1] + (fog[1] - c[1]) * t;
    out[2] = c[2] + (fog[2] - c[2]) * t;
    return out;
  }

  /* ---------------- camera ---------------- */
  function Camera() {
    this.pos = [0, 100, 200];
    this.target = [0, 0, 0];
    this.up = [0, 1, 0];
    this.fov = 45;
    this.w = 1; this.h = 1;
    this.f = 1;
    this.ox = 0; this.oy = 0;
    this.fwd = [0, 0, -1];
    this.right = [1, 0, 0];
    this.upv = [0, 1, 0];
    this._p = [0, 0, 0, 0];
  }
  Camera.prototype.update = function (w, h) {
    this.w = w; this.h = h;
    this.f = (h * 0.5) / Math.tan(this.fov * Math.PI / 360);
    var f = norm(sub(this.target, this.pos));
    var r = norm(cross(f, this.up));
    if (!isFinite(r[0])) r = [1, 0, 0];
    var u = cross(r, f);
    this.fwd = f; this.right = r; this.upv = u;
    return this;
  };
  Camera.prototype.project = function (p) {
    var dx = p[0] - this.pos[0], dy = p[1] - this.pos[1], dz = p[2] - this.pos[2];
    var z = dx * this.fwd[0] + dy * this.fwd[1] + dz * this.fwd[2];
    if (z < 0.22) return null;
    var x = dx * this.right[0] + dy * this.right[1] + dz * this.right[2];
    var y = dx * this.upv[0] + dy * this.upv[1] + dz * this.upv[2];
    var s = this.f / z;
    return { x: this.w * 0.5 + this.ox + x * s, y: this.h * 0.5 + this.oy - y * s, z: z, s: s };
  };
  /* allocation-free projection: writes [sx, sy, z, scale] into out */
  Camera.prototype.projXYZ = function (px, py, pz, out) {
    var dx = px - this.pos[0], dy = py - this.pos[1], dz = pz - this.pos[2];
    var z = dx * this.fwd[0] + dy * this.fwd[1] + dz * this.fwd[2];
    if (z < 0.22) return false;
    var x = dx * this.right[0] + dy * this.right[1] + dz * this.right[2];
    var y = dx * this.upv[0] + dy * this.upv[1] + dz * this.upv[2];
    var s = this.f / z;
    out[0] = this.w * 0.5 + this.ox + x * s;
    out[1] = this.h * 0.5 + this.oy - y * s;
    out[2] = z;
    out[3] = s;
    return true;
  };
  Camera.prototype.copy = function () {
    var c = new Camera();
    c.pos = this.pos.slice(); c.target = this.target.slice();
    c.fov = this.fov; c.up = this.up.slice(); c.ox = this.ox; c.oy = this.oy;
    return c;
  };

  /* ---------------- primitive buffer ---------------- */
  function Buffer() {
    this.items = [];
    this.n = 0;
    this.order = [];
  }
  Buffer.prototype.reset = function () { this.n = 0; };
  Buffer.prototype.slot = function () {
    var it = this.items[this.n];
    if (!it) {
      it = { pts: [], n: 0, d: 0, fill: null, stroke: null, lw: 1, alpha: 1, blend: null, dash: null, glow: 0 };
      it.pts = [];
      this.items[this.n] = it;
    }
    this.n++;
    it.n = 0;
    it.d = 0; it.fill = null; it.stroke = null; it.lw = 1;
    it.alpha = 1; it.blend = null; it.dash = null; it.glow = 0;
    it.pts.length = 0;
    return it;
  };

  function poly(ctx, buf, cam, pts3, fill, opts) {
    opts = opts || {};
    var n = pts3.length;
    var zsum = 0;
    var it = buf.slot();
    for (var i = 0; i < n; i++) {
      var p = cam.project(pts3[i]);
      if (!p) { buf.n--; return null; }
      it.pts.push(p.x, p.y);
      zsum += p.z;
    }
    it.n = n;
    it.d = zsum / n - (opts.bias || 0);
    it.fill = fill;
    it.stroke = opts.stroke || null;
    it.lw = opts.lw || 1;
    it.alpha = opts.alpha == null ? 1 : opts.alpha;
    it.blend = opts.blend || null;
    it.glow = opts.glow || 0;
    return it;
  }

  /* push a polygon from already-projected screen points (flat array xy) */
  function pushScreen(buf, xy, count, depth, fill, opts) {
    opts = opts || {};
    var it = buf.slot();
    it.n = count;
    for (var i = 0, k = 0; i < count; i++, k += 2) it.pts.push(xy[k], xy[k + 1]);
    it.d = depth - (opts.bias || 0);
    it.fill = fill;
    it.stroke = opts.stroke || null;
    it.lw = opts.lw || 1;
    it.alpha = opts.alpha == null ? 1 : opts.alpha;
    it.blend = opts.blend || null;
    it.glow = opts.glow || 0;
    return it;
  }

  /* immediate-mode fill, for the flat ground layers that sit under everything */
  function fillDirect(ctx, cam, pts3, fill) {
    ctx.beginPath();
    var n = pts3.length;
    for (var i = 0; i < n; i++) {
      var p = cam.project(pts3[i]);
      if (!p) return false;
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    return true;
  }
  function strokeDirect(ctx, cam, pts3, color, worldW, close) {
    ctx.beginPath();
    var n = pts3.length, acc = 0, cnt = 0;
    for (var i = 0; i < n; i++) {
      var p = cam.project(pts3[i]);
      if (!p) return false;
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      acc += p.s; cnt++;
    }
    if (close) ctx.closePath();
    ctx.lineWidth = Math.max(0.6, (worldW || 0.12) * (acc / cnt));
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    return true;
  }

  function line(ctx, buf, cam, a, b, color, worldW, opts) {
    opts = opts || {};
    var pa = cam.project(a), pb = cam.project(b);
    if (!pa || !pb) return null;
    var it = buf.slot();
    it.n = 2;
    it.d = (pa.z + pb.z) * 0.5 - (opts.bias || 0);
    it.pts.push(pa.x, pa.y, pb.x, pb.y);
    it.stroke = color;
    it.lw = Math.max(0.7, (worldW || 0.12) * (pa.s + pb.s) * 0.5);
    it.alpha = opts.alpha == null ? 1 : opts.alpha;
    it.fill = null;
    it.dash = opts.dash || null;
    return it;
  }

  function polyline(ctx, buf, cam, pts3, color, worldW, opts) {
    opts = opts || {};
    var out = [], zsum = 0, i, p;
    for (i = 0; i < pts3.length; i++) {
      p = cam.project(pts3[i]);
      if (!p) return null;
      out.push(p); zsum += p.z;
    }
    var it = buf.slot();
    it.n = out.length;
    it.d = zsum / out.length - (opts.bias || 0);
    for (i = 0; i < out.length; i++) it.pts.push(out[i].x, out[i].y);
    it.stroke = color;
    var avg = 0;
    for (i = 0; i < out.length; i++) avg += out[i].s;
    avg /= out.length;
    it.lw = Math.max(0.7, (worldW || 0.2) * avg);
    it.alpha = opts.alpha == null ? 1 : opts.alpha;
    it.dash = opts.dash || null;
    return it;
  }

  /* ---------------- sort + draw (with fill batching) ---------------- */
  var SEAM = 0.9;   /* px of same-colour stroke that closes AA cracks between facets */

  function sortAndDraw(ctx, buf, opts) {
    opts = opts || {};
    var items = buf.items, n = buf.n;
    if (!n) return;
    var order = buf.order;
    order.length = n;
    for (var i = 0; i < n; i++) order[i] = i;
    order.sort(function (a, b) { return items[b].d - items[a].d; });

    var seam = opts.seam == null ? SEAM : opts.seam;
    var batchFill = null;
    var p = null;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function flush() {
      if (batchFill === null) return;
      ctx.fillStyle = batchFill;
      ctx.fill();
      if (seam > 0) {
        ctx.strokeStyle = batchFill;
        ctx.lineWidth = seam;
        ctx.stroke();
      }
      batchFill = null;
    }

    for (var k = 0; k < n; k++) {
      var it = items[order[k]];
      if (it.alpha <= 0.004) continue;
      var batched = (typeof it.fill === 'string') && !it.stroke && !it.blend && it.alpha === 1;
      if (batched) {
        if (batchFill === null) {
          ctx.beginPath();
          batchFill = it.fill;
        } else if (batchFill !== it.fill) {
          flush();
          ctx.beginPath();
          batchFill = it.fill;
        }
        p = it.pts;
        ctx.moveTo(p[0], p[1]);
        for (var m = 2; m < p.length; m += 2) ctx.lineTo(p[m], p[m + 1]);
        ctx.closePath();
        continue;
      }
      flush();
      ctx.globalAlpha = it.alpha;
      ctx.globalCompositeOperation = it.blend || 'source-over';
      if (it.fill) {
        ctx.beginPath();
        p = it.pts;
        ctx.moveTo(p[0], p[1]);
        for (var q = 2; q < p.length; q += 2) ctx.lineTo(p[q], p[q + 1]);
        ctx.closePath();
        ctx.fillStyle = it.fill;
        ctx.fill();
      }
      if (it.stroke) {
        ctx.beginPath();
        var s = it.pts;
        if (s.length === 4) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
        else {
          ctx.moveTo(s[0], s[1]);
          for (var w = 2; w < s.length; w += 2) ctx.lineTo(s[w], s[w + 1]);
          if (it.fill) ctx.closePath();
        }
        if (it.dash) ctx.setLineDash(it.dash); else ctx.setLineDash([]);
        ctx.lineWidth = it.lw;
        ctx.strokeStyle = it.stroke;
        ctx.stroke();
      }
    }
    flush();
    ctx.setLineDash([]);
    ctx.restore();
  }

  /* ---------------- glow sprite ---------------- */
  function glow(ctx, x, y, r, color, alpha) {
    if (r <= 0.5 || alpha <= 0.002) return;
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(0.28, rgba(color, alpha * 0.42));
    g.addColorStop(0.62, rgba(color, alpha * 0.10));
    g.addColorStop(1, rgba(color, 0));
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

  /* soft elliptical glow, for pools of light on the ground */
  function pool(ctx, x, y, rx, ry, color, alpha) {
    if (rx <= 0.5 || ry <= 0.5 || alpha <= 0.002) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    var g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(0.45, rgba(color, alpha * 0.36));
    g.addColorStop(1, rgba(color, 0));
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(-rx, -rx, rx * 2, rx * 2);
    ctx.restore();
  }

  /* ---------------- bloom ---------------- */
  function makeBloom(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(w / 4));
    c.height = Math.max(2, Math.round(h / 4));
    return c;
  }
  function makeBloomWide(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(w / 12));
    c.height = Math.max(2, Math.round(h / 12));
    return c;
  }
  /* two-stage bloom: a tight halo plus a wide atmospheric wash */
  function applyBloom(dst, src, small, wide, amount, blurPx) {
    if (amount <= 0) return;
    var sc = small.getContext('2d');
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.globalCompositeOperation = 'source-over';
    sc.clearRect(0, 0, small.width, small.height);
    sc.drawImage(src, 0, 0, small.width, small.height);

    dst.save();
    dst.setTransform(1, 0, 0, 1, 0, 0);
    dst.globalCompositeOperation = 'lighter';
    dst.globalAlpha = amount;
    dst.filter = 'blur(' + blurPx + 'px)';
    dst.drawImage(small, 0, 0, dst.canvas.width, dst.canvas.height);
    dst.restore();

    if (wide && wide.width > 4) {
      var wc = wide.getContext('2d');
      wc.setTransform(1, 0, 0, 1, 0, 0);
      wc.clearRect(0, 0, wide.width, wide.height);
      wc.drawImage(src, 0, 0, wide.width, wide.height);
      dst.save();
      dst.setTransform(1, 0, 0, 1, 0, 0);
      dst.globalCompositeOperation = 'lighter';
      dst.globalAlpha = amount * 0.75;
      dst.filter = 'blur(' + (blurPx * 2.2) + 'px)';
      dst.drawImage(wide, 0, 0, dst.canvas.width, dst.canvas.height);
      dst.restore();
    }
    dst.filter = 'none';
  }

  /* ---------------- textures ---------------- */
  function noiseTile(size, seed, mono) {
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var x = c.getContext('2d');
    var r = rng(seed || 3);
    var img = x.createImageData(size, size);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var v = 118 + (r() - 0.5) * 150;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    return c;
  }
  /* fine turf: short blades of slightly different greens, tiled */
  function grassTile(size, seed) {
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var x = c.getContext('2d');
    var r = rng(seed || 11);
    x.fillStyle = 'rgb(128,128,128)';
    x.fillRect(0, 0, size, size);
    for (var i = 0; i < size * 26; i++) {
      var px = r() * size, py = r() * size;
      var v = 108 + r() * 46;
      x.fillStyle = 'rgba(' + (v | 0) + ',' + ((v + 6) | 0) + ',' + (v | 0) + ',' + (0.20 + r() * 0.5).toFixed(2) + ')';
      x.fillRect(px, py, 1, 1 + (r() < 0.3 ? 1 : 0));
    }
    return c;
  }

  /* ---------------- deterministic noise ---------------- */
  function hash3(a, b, c) {
    var h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263) ^ Math.imul(c + 1, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function rng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), 1 | t);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }



  /* scalar light level, for palette-quantised shading */
  function lightLevel(nx, ny, nz, px, py, pz) {
    var lr = AMB[0], lg = AMB[1], lb = AMB[2];
    for (var i = 0; i < 4; i++) {
      var L = LIGHTS[i];
      var dx = L.p[0] - px, dy = L.p[1] - py, dz = L.p[2] - pz;
      var d2 = dx * dx + dy * dy + dz * dz;
      var ndl = (nx * dx + ny * dy + nz * dz) / Math.sqrt(d2);
      if (ndl <= 0) continue;
      var k = ndl * L.i / (1 + d2 / (LIGHT_FALLOFF * LIGHT_FALLOFF));
      lr += k * L.cr; lg += k * L.cg; lb += k * L.cb;
    }
    if (ny < 0) { var b = -ny * 0.9; lr += BOUNCE[0] * b; lg += BOUNCE[1] * b; lb += BOUNCE[2] * b; }
    return lr * 0.34 + lg * 0.45 + lb * 0.21;
  }

  /* a soft light sprite, built once and reused instead of a radial
     gradient per light per frame */
  var SPRITES = {};
  function glowSprite(color, size) {
    var key = color[0] + '_' + color[1] + '_' + color[2] + '_' + size;
    var c = SPRITES[key];
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = size;
    var x = c.getContext('2d');
    var r = size * 0.5;
    var g = x.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, 'rgba(' + color[0] + ',' + color[1] + ',' + color[2] + ',0.95)');
    g.addColorStop(0.25, 'rgba(' + color[0] + ',' + color[1] + ',' + color[2] + ',0.42)');
    g.addColorStop(0.6, 'rgba(' + color[0] + ',' + color[1] + ',' + color[2] + ',0.09)');
    g.addColorStop(1, 'rgba(' + color[0] + ',' + color[1] + ',' + color[2] + ',0)');
    x.fillStyle = g;
    x.fillRect(0, 0, size, size);
    SPRITES[key] = c;
    return c;
  }
  function drawSprite(ctx, sprite, x, y, r, alpha) {
    if (r < 1 || alpha <= 0.004) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

  /* ---------------- colour LUT ----------------
     Shading produces thousands of slightly different colours per frame.
     Quantising to 5 bits per channel and caching the css string keeps the
     loop free of string allocation and lets identical facets batch into a
     single fill. */
  var LUT = new Map();
  var LUT_N = 0;
  function lutColor(r, g, b) {
    r = r < 0 ? 0 : (r > 255 ? 255 : r);
    g = g < 0 ? 0 : (g > 255 ? 255 : g);
    b = b < 0 ? 0 : (b > 255 ? 255 : b);
    var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    var s = LUT.get(key);
    if (s === undefined) {
      s = 'rgb(' + (((r >> 3) << 3) | 4) + ',' + (((g >> 3) << 3) | 4) + ',' + (((b >> 3) << 3) | 4) + ')';
      LUT.set(key, s);
      LUT_N++;
    }
    return s;
  }

  /* ---------------- quad batch ----------------
     Facets of one surface never overlap each other, so they can be drawn in
     any order: bucket them by colour and pay one fill per colour instead of
     one per facet. Buckets persist between frames, so after the first frame
     the whole pass allocates nothing. */
  function Batch() {
    this.map = new Map();
    this.list = [];
    this.used = [];
  }
  Batch.prototype.reset = function () {
    for (var i = 0; i < this.list.length; i++) this.list[i].len = 0;
    this.used.length = 0;
  };
  Batch.prototype.quad = function (fill, x0, y0, x1, y1, x2, y2, x3, y3) {
    var b = this.map.get(fill);
    if (b === undefined) {
      b = { fill: fill, buf: new Float32Array(512), len: 0 };
      this.map.set(fill, b);
      this.list.push(b);
    }
    if (b.len === 0) this.used.push(b);
    if (b.len + 8 > b.buf.length) {
      var nb = new Float32Array(b.buf.length * 2);
      nb.set(b.buf);
      b.buf = nb;
    }
    var q = b.buf, l = b.len;
    q[l] = x0; q[l + 1] = y0; q[l + 2] = x1; q[l + 3] = y1;
    q[l + 4] = x2; q[l + 5] = y2; q[l + 6] = x3; q[l + 7] = y3;
    b.len = l + 8;
  };
  Batch.prototype.tri = function (fill, x0, y0, x1, y1, x2, y2) {
    this.quad(fill, x0, y0, x1, y1, x2, y2, x2, y2);
  };
  Batch.prototype.draw = function (ctx, seam) {
    var u = this.used;
    for (var i = 0; i < u.length; i++) {
      var b = u[i], q = b.buf;
      ctx.beginPath();
      for (var j = 0, n = b.len; j < n; j += 8) {
        ctx.moveTo(q[j], q[j + 1]);
        ctx.lineTo(q[j + 2], q[j + 3]);
        ctx.lineTo(q[j + 4], q[j + 5]);
        ctx.lineTo(q[j + 6], q[j + 7]);
        ctx.closePath();
      }
      ctx.fillStyle = b.fill;
      ctx.fill();
      if (seam > 0) {
        ctx.strokeStyle = b.fill;
        ctx.lineWidth = seam;
        ctx.stroke();
      }
    }
  };

  /* single-pass bloom: downsample, then add back upscaled. The upscale's
     bilinear filter is the blur, so no canvas filter is needed. */
  function bloomPass(dst, small, amount, wide) {
    if (amount <= 0) return;
    dst.save();
    dst.setTransform(1, 0, 0, 1, 0, 0);
    dst.globalCompositeOperation = 'lighter';
    dst.globalAlpha = amount;
    dst.imageSmoothingEnabled = true;
    dst.drawImage(small, 0, 0, dst.canvas.width, dst.canvas.height);
    if (wide && wide.width > 3) {
      dst.globalAlpha = amount * 0.6;
      dst.drawImage(wide, 0, 0, dst.canvas.width, dst.canvas.height);
    }
    dst.restore();
  }

  global.ENG = {
    TAU: TAU,
    clamp: clamp, lerp: lerp, vlerp: vlerp, mix: mix, mixc: mixc, scalec: scalec, clampc: clampc,
    easeInOut: easeInOut, easeOut: easeOut, smoothstep: smoothstep, damp: damp, dampAngle: dampAngle,
    spow: spow, sub: sub, add: add, mul: mul, dot: dot, cross: cross, norm: norm,
    rgba: rgba, rgb: rgb, lit: lit, fogMix: fogMix, AMB: AMB,
    Camera: Camera, Buffer: Buffer, poly: poly, pushScreen: pushScreen, polyline: polyline, line: line,
    sortAndDraw: sortAndDraw, fillDirect: fillDirect, strokeDirect: strokeDirect,
    glow: glow, pool: pool, makeBloom: makeBloom, makeBloomWide: makeBloomWide, applyBloom: applyBloom, bloomPass: bloomPass,
    lutColor: lutColor, Batch: Batch, lightLevel: lightLevel, glowSprite: glowSprite, drawSprite: drawSprite,
    noiseTile: noiseTile, grassTile: grassTile, hash3: hash3, rng: rng
  };
})(window);
