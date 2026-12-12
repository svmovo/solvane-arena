/* ============================================================
   Solvane Arena - tiny 3D engine on canvas 2D
   No dependencies, no build step. Classic script (works on file://)
   ============================================================ */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;

  /* ---------------- math ---------------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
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
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  function rgba(c, a) {
    return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + a.toFixed(3) + ')';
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
  }
  Camera.prototype.update = function (w, h) {
    this.w = w; this.h = h;
    this.f = (h * 0.5) / Math.tan(this.fov * Math.PI / 360);
    var f = norm(sub(this.target, this.pos));
    var r = norm(cross(f, this.up));
    if (!isFinite(r[0])) { r = [1, 0, 0]; }
    var u = cross(r, f);
    this.fwd = f; this.right = r; this.upv = u;
    return this;
  };
  Camera.prototype.project = function (p) {
    var dx = p[0] - this.pos[0], dy = p[1] - this.pos[1], dz = p[2] - this.pos[2];
    var z = dx * this.fwd[0] + dy * this.fwd[1] + dz * this.fwd[2];
    if (z < 0.25) return null;
    var x = dx * this.right[0] + dy * this.right[1] + dz * this.right[2];
    var y = dx * this.upv[0] + dy * this.upv[1] + dz * this.upv[2];
    var s = this.f / z;
    return { x: this.w * 0.5 + this.ox + x * s, y: this.h * 0.5 + this.oy - y * s, z: z, s: s };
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
  }
  Buffer.prototype.reset = function () { this.n = 0; };
  Buffer.prototype.slot = function () {
    var it = this.items[this.n];
    if (!it) {
      it = { pts: [], d: 0, fill: null, stroke: null, lw: 1, glow: 0, alpha: 1, blend: null, dash: null };
      it.pts = [];
      this.items[this.n] = it;
    }
    this.n++;
    it.d = 0; it.fill = null; it.stroke = null; it.lw = 1; it.glow = 0;
    it.alpha = 1; it.blend = null; it.pts.length = 0; it.dash = null;
    return it;
  };

  function poly(ctx, buf, cam, pts3, fill, opts) {
    opts = opts || {};
    var n = pts3.length;
    var zsum = 0;
    var out = [];
    for (var i = 0; i < n; i++) {
      var pr = cam.project(pts3[i]);
      if (!pr) return null;
      out.push(pr);
      zsum += pr.z;
    }
    var it = buf.slot();
    it.d = zsum / n - (opts.bias || 0);
    for (var j = 0; j < out.length; j++) it.pts.push(out[j].x, out[j].y);
    it.fill = fill;
    it.stroke = opts.stroke || null;
    it.lw = opts.lw || 1;
    it.alpha = opts.alpha == null ? 1 : opts.alpha;
    it.blend = opts.blend || null;
    return it;
  }

  /* immediate-mode fill, for the flat ground layer that is always below the stands */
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
    ctx.stroke();
    return true;
  }

  function line(ctx, buf, cam, a, b, color, worldW, opts) {
    opts = opts || {};
    var pa = cam.project(a), pb = cam.project(b);
    if (!pa || !pb) return null;
    var it = buf.slot();
    it.d = (pa.z + pb.z) * 0.5 - (opts.bias || 0);
    it.pts.push(pa.x, pa.y, pb.x, pb.y);
    it.stroke = color;
    it.lw = Math.max(0.7, (worldW || 0.12) * (pa.s + pb.s) * 0.5);
    it.alpha = opts.alpha == null ? 1 : opts.alpha;
    it.fill = null;
    it.dash = opts.dash || null;
    return it;
  }

  function polyline(ctx, buf, cam, pts3, color, worldW) {
    var out = [], zsum = 0, i, p;
    for (i = 0; i < pts3.length; i++) {
      p = cam.project(pts3[i]);
      if (!p) return null;
      out.push(p); zsum += p.z;
    }
    var it = buf.slot();
    it.d = zsum / out.length;
    for (i = 0; i < out.length; i++) it.pts.push(out[i].x, out[i].y);
    it.stroke = color;
    var avg = 0;
    for (i = 0; i < out.length; i++) avg += out[i].s;
    avg /= out.length;
    it.lw = Math.max(0.7, (worldW || 0.2) * avg);
    return it;
  }

  function sortAndDraw(ctx, buf, opts) {
    var items = buf.items, n = buf.n;
    var arr = items.slice(0, n);
    arr.sort(function (a, b) { return b.d - a.d; });
    ctx.save();
    for (var i = 0; i < n; i++) {
      var it = arr[i];
      if (it.alpha <= 0.004) continue;
      ctx.globalAlpha = it.alpha;
      if (it.blend) ctx.globalCompositeOperation = it.blend;
      else ctx.globalCompositeOperation = 'source-over';
      if (it.fill) {
        ctx.beginPath();
        var p = it.pts;
        ctx.moveTo(p[0], p[1]);
        for (var k = 2; k < p.length; k += 2) ctx.lineTo(p[k], p[k + 1]);
        ctx.closePath();
        ctx.fillStyle = it.fill;
        ctx.fill();
      }
      if (it.stroke) {
        ctx.beginPath();
        var q = it.pts;
        if (q.length === 4) { ctx.moveTo(q[0], q[1]); ctx.lineTo(q[2], q[3]); }
        else {
          ctx.moveTo(q[0], q[1]);
          for (var m = 2; m < q.length; m += 2) ctx.lineTo(q[m], q[m + 1]);
          if (it.fill) ctx.closePath();
        }
        if (it.dash) ctx.setLineDash(it.dash); else ctx.setLineDash([]);
        ctx.lineWidth = it.lw;
        ctx.strokeStyle = it.stroke;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /* ---------------- glow sprite ---------------- */
  function glow(ctx, x, y, r, color, alpha) {
    if (r <= 0.5) return;
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(0.35, rgba(color, alpha * 0.35));
    g.addColorStop(1, rgba(color, 0));
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }

  /* ---------------- bloom ---------------- */
  function makeBloom(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(w / 4));
    c.height = Math.max(2, Math.round(h / 4));
    return c;
  }
  function applyBloom(dst, src, small, amount, blurPx) {
    var sc = small.getContext('2d');
    sc.clearRect(0, 0, small.width, small.height);
    sc.drawImage(src, 0, 0, small.width, small.height);
    dst.save();
    dst.globalCompositeOperation = 'lighter';
    dst.globalAlpha = amount;
    dst.filter = 'blur(' + blurPx + 'px)';
    dst.drawImage(small, 0, 0, dst.canvas.width, dst.canvas.height);
    dst.filter = 'none';
    dst.restore();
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

  global.ENG = {
    TAU: TAU,
    clamp: clamp, lerp: lerp, vlerp: vlerp, mix: mix, easeInOut: easeInOut, easeOut: easeOut,
    smoothstep: smoothstep, sub: sub, add: add, mul: mul, dot: dot, cross: cross, norm: norm,
    rgba: rgba, Camera: Camera, Buffer: Buffer, poly: poly, polyline: polyline, line: line, sortAndDraw: sortAndDraw,
    fillDirect: fillDirect, strokeDirect: strokeDirect,
    glow: glow, makeBloom: makeBloom, applyBloom: applyBloom, hash3: hash3, rng: rng
  };
})(window);
