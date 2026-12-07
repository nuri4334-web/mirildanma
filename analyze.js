// Mırıldan → Nota: ses analizi (perde algılama + notaya bölme)
// Tarayıcıda window.Analyze, Node'da module.exports olarak çalışır.
(function (root) {
  'use strict';

  var NAMES_TR = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
  var NAMES_EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function noteName(midi, withOctave) {
    var n = NAMES_TR[((midi % 12) + 12) % 12];
    return withOctave === false ? n : n + (Math.floor(midi / 12) - 1);
  }
  function noteNameEn(midi) {
    return NAMES_EN[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }
  function freqToMidi(f) { return 69 + 12 * Math.log2(f / 440); }

  // 44.1/48 kHz sesi ~22-24 kHz'e indir (hız için). Basit ortalama = hafif alçak geçiren filtre.
  function downsample(x, sr) {
    var factor = sr >= 32000 ? 2 : 1;
    if (factor === 1) return { data: x, sr: sr };
    var n = Math.floor(x.length / factor), out = new Float32Array(n);
    for (var i = 0; i < n; i++) out[i] = 0.5 * (x[2 * i] + x[2 * i + 1]);
    return { data: out, sr: sr / factor };
  }

  // YIN perde algılama. buf uzunluğu 2*W. Döner: {freq, clarity} veya null
  function yin(buf, offset, W, sr, minF, maxF, thresh) {
    var tauMin = Math.max(2, Math.floor(sr / maxF));
    var tauMax = Math.min(W - 1, Math.floor(sr / minF));
    var d = new Float32Array(tauMax + 2);
    for (var tau = 1; tau <= tauMax + 1; tau++) {
      var s = 0;
      for (var j = 0; j < W; j++) {
        var diff = buf[offset + j] - buf[offset + j + tau];
        s += diff * diff;
      }
      d[tau] = s;
    }
    // birikimli ortalama normalize fark
    var cmnd = new Float32Array(tauMax + 2);
    cmnd[0] = 1;
    var run = 0;
    for (tau = 1; tau <= tauMax + 1; tau++) {
      run += d[tau];
      cmnd[tau] = run > 0 ? d[tau] * tau / run : 1;
    }
    var best = -1;
    for (tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau] < thresh) {
        while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      // eşik altı yok: global minimumu al, yeterince iyiyse kabul et
      var mv = 1e9;
      for (tau = tauMin; tau <= tauMax; tau++) if (cmnd[tau] < mv) { mv = cmnd[tau]; best = tau; }
      if (mv > 0.3) return null;
    }
    // parabolik interpolasyon
    var t = best;
    if (t > 1 && t < tauMax + 1) {
      var a = cmnd[t - 1], b = cmnd[t], c = cmnd[t + 1];
      var den = a + c - 2 * b;
      if (den !== 0) t = t + 0.5 * (a - c) / den;
    }
    return { freq: sr / t, clarity: 1 - cmnd[best] };
  }

  // Tek bir kısa pencere için canlı perde (kayıt sırasında gösterim)
  function livePitch(samples, sr) {
    var ds = downsample(samples, sr);
    var W = 512;
    if (ds.data.length < 2 * W) return null;
    var off = ds.data.length - 2 * W;
    var rms = 0;
    for (var i = off; i < ds.data.length; i++) rms += ds.data[i] * ds.data[i];
    rms = Math.sqrt(rms / (2 * W));
    if (rms < 0.01) return null;
    var r = yin(ds.data, off, W, ds.sr, 65, 1100, 0.15);
    if (!r) return null;
    return { midi: freqToMidi(r.freq), rms: rms };
  }

  function median(arr) {
    if (!arr.length) return NaN;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
  }
  function percentile(arr, p) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  }

  // Tüm kaydı kare kare analiz et
  function pitchTrack(samples, sr, opts) {
    opts = opts || {};
    var ds = downsample(samples, sr);
    var x = ds.data, fs = ds.sr;
    var W = 512, hop = 256; // ~21ms pencere yarısı, ~11ms adım (24kHz'de)
    var frames = [];
    var rmsList = [];
    for (var off = 0; off + 2 * W <= x.length; off += hop) {
      var rms = 0;
      for (var i = off; i < off + 2 * W; i++) rms += x[i] * x[i];
      rms = Math.sqrt(rms / (2 * W));
      rmsList.push(rms);
      frames.push({ t: (off + W) / fs, rms: rms, midi: null });
    }
    if (!frames.length) return { frames: [], hop: hop / fs };
    var noise = percentile(rmsList, 0.15);
    var peak = percentile(rmsList, 0.97);
    var gate = Math.max(noise * 2.5, peak * 0.1, 0.004);
    for (var k = 0; k < frames.length; k++) {
      if (frames[k].rms < gate) continue;
      var r = yin(x, k * hop, W, fs, opts.minF || 65, opts.maxF || 1100, 0.15);
      if (r && r.clarity > 0.65) frames[k].midi = freqToMidi(r.freq);
    }
    // oktav sıçraması düzeltme + 5'li medyan filtre
    var raw = frames.map(function (f) { return f.midi; });
    for (k = 0; k < frames.length; k++) {
      if (raw[k] == null) continue;
      var win = [];
      for (var j = Math.max(0, k - 2); j <= Math.min(frames.length - 1, k + 2); j++) if (raw[j] != null) win.push(raw[j]);
      var med = median(win);
      var v = raw[k];
      if (Math.abs(v - med) > 9) { // muhtemel oktav hatası
        v += Math.round((med - v) / 12) * 12;
      }
      frames[k].midi = win.length >= 3 ? median(win.map(function (w) { return Math.abs(w - med) > 9 ? w + Math.round((med - w) / 12) * 12 : w; })) : v;
    }
    // tek başına kalan sesli kareleri at
    for (k = 0; k < frames.length; k++) {
      if (frames[k].midi == null) continue;
      var prev = k > 0 && frames[k - 1].midi != null, next = k < frames.length - 1 && raw[k + 1] != null;
      if (!prev && !next) frames[k].midi = null;
    }
    return { frames: frames, hop: hop / fs, gate: gate };
  }

  // Ses kişisel akorttan biraz kayık olabilir: ortalama sapmayı bul (çember ortalaması)
  function tuningOffset(frames) {
    var sx = 0, sy = 0, n = 0;
    frames.forEach(function (f) {
      if (f.midi == null) return;
      var a = 2 * Math.PI * (f.midi - Math.round(f.midi));
      sx += Math.cos(a); sy += Math.sin(a); n++;
    });
    if (!n) return 0;
    return Math.atan2(sy, sx) / (2 * Math.PI);
  }

  // Kareleri notalara böl
  function segment(track, opts) {
    opts = opts || {};
    var frames = track.frames, hop = track.hop;
    var minDur = opts.minDur || 0.08;
    var tune = opts.tune !== false ? tuningOffset(frames) : 0;
    var notes = [];
    var cur = null;
    var gapCount = 0, devCount = 0, devStart = -1;
    var GAP = 4;      // ~45ms sessizlik notayı bitirir
    var STABLE = 5;   // ~55ms farklı perde → yeni nota

    function close(endIdx) {
      if (!cur) return;
      var vals = cur.vals;
      var start = frames[cur.start].t - hop / 2;
      var end = frames[endIdx].t + hop / 2;
      if (end - start >= minDur && vals.length >= 3) {
        var m = median(vals);
        notes.push({ start: start, end: end, midi: Math.round(m), raw: m, peak: cur.peak });
      }
      cur = null;
    }
    function open(idx) {
      cur = { start: idx, vals: [], peak: 0, dipped: false };
    }

    for (var k = 0; k < frames.length; k++) {
      var f = frames[k];
      if (f.midi == null) {
        if (cur) {
          gapCount++;
          cur.dipped = true; // kısa sessizlik (ünsüz) → aynı perdede yeni hece olabilir
          if (gapCount >= GAP) { close(k - gapCount); gapCount = 0; devCount = 0; }
        }
        continue;
      }
      var m = f.midi - tune;
      if (!cur) { open(k); gapCount = 0; devCount = 0; }
      gapCount = 0;
      var ref = cur.vals.length ? median(cur.vals.slice(-12)) : m;
      if (cur.vals.length >= 3 && Math.abs(m - ref) >= 0.75) {
        if (devCount === 0) devStart = k;
        devCount++;
        if (devCount >= STABLE) {
          // perde değişti: değişim noktasında böl
          var keep = cur.vals.length - (devCount - 1);
          cur.vals = cur.vals.slice(0, Math.max(0, keep));
          close(devStart - 1);
          open(devStart);
          for (var q = devStart; q <= k; q++) if (frames[q].midi != null) cur.vals.push(frames[q].midi - tune);
          devCount = 0;
          continue;
        }
      } else {
        devCount = 0;
      }
      // aynı perdede tekrar eden hece: ses düşüp tekrar yükselirse böl
      if (opts.splitRepeats !== false) {
        if (f.rms > cur.peak) cur.peak = f.rms;
        if (cur.vals.length > 6 && f.rms < cur.peak * 0.5) cur.dipped = true;
        else if (cur.dipped && f.rms > cur.peak * 0.75) {
          close(k - 1); open(k); cur.peak = f.rms;
        }
      }
      cur.vals.push(m);
    }
    if (cur) close(frames.length - 1 - gapCount);

    // çok yakın ve aynı perdedeki notaları birleştir (titreşim kaynaklı bölünme)
    var merged = [];
    notes.forEach(function (n) {
      var p = merged[merged.length - 1];
      if (p && p.midi === n.midi && n.start - p.end < 0.03 && (p.end - p.start < 0.12 || n.end - n.start < 0.12)) {
        p.end = n.end;
      } else merged.push(n);
    });
    // kısa geçiş notalarını (kaydırma) at
    return { notes: merged.filter(function (n) { return n.end - n.start >= minDur; }), tune: tune };
  }

  // Ton tahmini (Krumhansl profilleri)
  var MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function corr(a, b) {
    var ma = 0, mb = 0, i;
    for (i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
    ma /= 12; mb /= 12;
    var num = 0, da = 0, db = 0;
    for (i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) * (a[i] - ma); db += (b[i] - mb) * (b[i] - mb); }
    return da && db ? num / Math.sqrt(da * db) : 0;
  }
  function detectKey(notes) {
    var hist = new Array(12).fill(0);
    notes.forEach(function (n) { hist[((n.midi % 12) + 12) % 12] += n.end - n.start; });
    var best = { score: -2 };
    for (var r = 0; r < 12; r++) {
      var rotM = [], rotm = [];
      for (var i = 0; i < 12; i++) { rotM.push(MAJ[(i - r + 12) % 12]); rotm.push(MIN[(i - r + 12) % 12]); }
      var sM = corr(hist, rotM), sm = corr(hist, rotm);
      if (sM > best.score) best = { root: r, minor: false, score: sM };
      if (sm > best.score) best = { root: r, minor: true, score: sm };
    }
    if (best.score < -1) return null;
    best.name = NAMES_TR[best.root] + (best.minor ? ' minör' : ' majör');
    var steps = best.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    best.pcs = steps.map(function (s) { return (s + best.root) % 12; });
    return best;
  }

  // Gamın dışında kalan notaları en yakın gam notasına çek
  function snapToKey(notes, key) {
    if (!key) return notes;
    return notes.map(function (n) {
      var pc = ((n.midi % 12) + 12) % 12;
      if (key.pcs.indexOf(pc) >= 0) return n;
      var up = n.midi + 1, dn = n.midi - 1;
      var upIn = key.pcs.indexOf(((up % 12) + 12) % 12) >= 0;
      var dnIn = key.pcs.indexOf(((dn % 12) + 12) % 12) >= 0;
      var target = n.midi;
      if (upIn && dnIn) target = (n.raw != null && n.raw > n.midi) ? up : dn;
      else if (upIn) target = up;
      else if (dnIn) target = dn;
      var c = Object.assign({}, n); c.midi = target; return c;
    });
  }

  function analyze(samples, sr, opts) {
    var track = pitchTrack(samples, sr, opts);
    var seg = segment(track, opts);
    var key = detectKey(seg.notes);
    return { track: track, notes: seg.notes, tune: seg.tune, key: key };
  }

  // Basit MIDI dosyası (format 0)
  function toMidi(notes, program, opts) {
    opts = opts || {};
    var speed = opts.speed || 1, transpose = opts.transpose || 0;
    var TPS = 960; // 120 BPM, 480 PPQ → saniyede 960 tick
    var ev = [];
    notes.forEach(function (n) {
      var on = Math.round(n.start / speed * TPS), off = Math.round(n.end / speed * TPS);
      var p = Math.max(0, Math.min(127, n.midi + transpose));
      ev.push({ t: on, d: [0x90, p, 96] });
      ev.push({ t: Math.max(on + 1, off), d: [0x80, p, 0] });
    });
    ev.sort(function (a, b) { return a.t - b.t || (a.d[0] === 0x80 ? -1 : 1); });
    function vlq(v) {
      var bytes = [v & 0x7f];
      while ((v >>= 7)) bytes.unshift((v & 0x7f) | 0x80);
      return bytes;
    }
    var trk = [];
    trk.push(0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20); // tempo 500000 µs
    trk.push(0, 0xc0, program & 0x7f);
    var last = 0;
    ev.forEach(function (e) { trk.push.apply(trk, vlq(e.t - last)); trk.push.apply(trk, e.d); last = e.t; });
    trk.push(0, 0xff, 0x2f, 0);
    var len = trk.length;
    var head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0,
      0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255];
    return new Uint8Array(head.concat(trk));
  }

  var api = {
    analyze: analyze, pitchTrack: pitchTrack, segment: segment, livePitch: livePitch,
    detectKey: detectKey, snapToKey: snapToKey, toMidi: toMidi,
    noteName: noteName, noteNameEn: noteNameEn, freqToMidi: freqToMidi
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Analyze = api;
})(typeof window !== 'undefined' ? window : this);
