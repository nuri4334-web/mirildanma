(function () {
  'use strict';
  var A = window.Analyze;
  var $ = function (id) { return document.getElementById(id); };

  var INSTRUMENTS = [
    ['acoustic_grand_piano', 'Piyano', 0],
    ['electric_piano_1', 'Elektrik piyano', 4],
    ['acoustic_guitar_nylon', 'Klasik gitar', 24],
    ['acoustic_guitar_steel', 'Akustik gitar', 25],
    ['electric_guitar_clean', 'Elektro gitar', 27],
    ['violin', 'Keman', 40],
    ['cello', 'Çello', 42],
    ['string_ensemble_1', 'Yaylı orkestra', 48],
    ['choir_aahs', 'Koro', 52],
    ['flute', 'Flüt', 73],
    ['pan_flute', 'Pan flüt (neye yakın)', 75],
    ['clarinet', 'Klarnet', 71],
    ['oboe', 'Obua', 68],
    ['alto_sax', 'Alto saksafon', 65],
    ['trumpet', 'Trompet', 56],
    ['sitar', 'Sitar (bağlamaya yakın)', 104],
    ['accordion', 'Akordeon', 21],
    ['harmonica', 'Mızıka', 22],
    ['church_organ', 'Kilise orgu', 19],
    ['marimba', 'Marimba', 12],
    ['xylophone', 'Ksilofon', 13],
    ['music_box', 'Müzik kutusu', 10],
    ['kalimba', 'Kalimba', 108],
    ['lead_1_square', 'Retro synth (8-bit)', 80],
    ['__synth', 'Basit synth (internetsiz)', 80]
  ];

  var ac = null;
  var rec = null;            // kayıt durumu
  var audio = null;          // {samples, sr}
  var result = null;         // analiz sonucu
  var notes = [];            // ekranda/çalınan notalar
  var selected = -1;
  var zoom = 1;
  var instCache = {};
  var playing = null;        // {t0, speed, end, inst, src, raf}
  var playPos = -1;

  function ensureAC() {
    if (!ac) {
      var C = window.AudioContext || window.webkitAudioContext;
      ac = new C();
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function status(t) { $('status').textContent = t || ''; }

  // ---------- Enstrümanlar ----------
  var sel = $('inst');
  INSTRUMENTS.forEach(function (it) {
    var o = document.createElement('option');
    o.value = it[0]; o.textContent = it[1]; sel.appendChild(o);
  });
  try { var savedInst = localStorage.getItem('mirildan.inst'); if (savedInst) sel.value = savedInst; } catch (e) {}
  sel.addEventListener('change', function () {
    try { localStorage.setItem('mirildan.inst', sel.value); } catch (e) {}
    if (ac) getInstrument(sel.value); // önden yükle
  });

  function simpleSynth(ctx) {
    var active = [];
    return {
      play: function (midi, when, o) {
        var f = 440 * Math.pow(2, (midi - 69) / 12);
        var osc = ctx.createOscillator(), g = ctx.createGain();
        osc.type = 'triangle'; osc.frequency.value = f;
        var d = (o && o.duration) || 0.4;
        g.gain.setValueAtTime(0, when);
        g.gain.linearRampToValueAtTime(0.3, when + 0.02);
        g.gain.setTargetAtTime(0.2, when + 0.02, 0.1);
        g.gain.setTargetAtTime(0, when + d, 0.05);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(when); osc.stop(when + d + 0.4);
        active.push(osc);
        osc.onended = function () { var i = active.indexOf(osc); if (i >= 0) active.splice(i, 1); };
      },
      stop: function () { active.slice().forEach(function (o) { try { o.stop(); } catch (e) {} }); active = []; }
    };
  }

  function getInstrument(name) {
    ensureAC();
    if (name === '__synth' || !window.Soundfont) return Promise.resolve(simpleSynth(ac));
    if (!instCache[name]) {
      status('Enstrüman yükleniyor…');
      instCache[name] = window.Soundfont.instrument(ac, name, { soundfont: 'FluidR3_GM', format: 'mp3', gain: 2.2 })
        .then(function (p) { status(''); return p; })
        .catch(function () {
          delete instCache[name];
          status('Enstrüman yüklenemedi (internet?) — basit synth kullanılıyor.');
          return simpleSynth(ac);
        });
    }
    return instCache[name];
  }

  // ---------- Kayıt ----------
  $('recBtn').addEventListener('click', function () {
    if (rec) stopRec(); else startRec();
  });

  function startRec() {
    stopPlay();
    ensureAC();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('liveInfo').textContent = 'Bu tarayıcı mikrofonu desteklemiyor. Güncel Chrome/Safari ile https üzerinden aç.';
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    }).then(function (stream) {
      var src = ac.createMediaStreamSource(stream);
      var proc = ac.createScriptProcessor(2048, 1, 1);
      var mute = ac.createGain(); mute.gain.value = 0;
      var chunks = [];
      proc.onaudioprocess = function (e) { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
      src.connect(proc); proc.connect(mute); mute.connect(ac.destination);
      rec = { stream: stream, src: src, proc: proc, mute: mute, chunks: chunks, t0: performance.now(), raf: 0 };
      $('recBtn').classList.add('on'); $('recBtn').textContent = 'BİTİR';
      $('liveInfo').textContent = 'Dinliyorum… Mırıldan.';
      liveLoop();
    }).catch(function (err) {
      $('liveInfo').textContent = 'Mikrofon izni alınamadı: ' + (err && err.message ? err.message : err) +
        '. Tarayıcı ayarlarından bu siteye mikrofon izni ver.';
    });
  }

  function liveLoop() {
    if (!rec) return;
    var ch = rec.chunks, need = 4096, buf = new Float32Array(need), filled = 0;
    for (var i = ch.length - 1; i >= 0 && filled < need; i--) {
      var c = ch[i], take = Math.min(c.length, need - filled);
      buf.set(c.subarray(c.length - take), need - filled - take);
      filled += take;
    }
    if (filled >= need) {
      var rms = 0; for (var k = need - 1024; k < need; k++) rms += buf[k] * buf[k];
      rms = Math.sqrt(rms / 1024);
      $('meterFill').style.width = Math.min(100, rms * 600) + '%';
      var p = A.livePitch(buf, ac.sampleRate);
      if (p) {
        var m = Math.round(p.midi), cents = Math.round((p.midi - m) * 100);
        $('liveNote').textContent = A.noteName(m);
        $('liveInfo').textContent = A.noteNameEn(m) + (cents >= 0 ? '  +' : '  ') + cents + ' sent';
      }
    }
    var secs = (performance.now() - rec.t0) / 1000;
    if (secs > 60) { stopRec(); return; }
    rec.raf = requestAnimationFrame(liveLoop);
  }

  function stopRec() {
    if (!rec) return;
    cancelAnimationFrame(rec.raf);
    try { rec.src.disconnect(); rec.proc.disconnect(); rec.mute.disconnect(); } catch (e) {}
    rec.stream.getTracks().forEach(function (t) { t.stop(); });
    var len = 0; rec.chunks.forEach(function (c) { len += c.length; });
    var all = new Float32Array(len), o = 0;
    rec.chunks.forEach(function (c) { all.set(c, o); o += c.length; });
    rec = null;
    $('recBtn').classList.remove('on'); $('recBtn').textContent = 'KAYIT';
    $('meterFill').style.width = '0';
    $('liveNote').textContent = '…';
    $('liveInfo').textContent = 'Analiz ediliyor…';
    audio = { samples: all, sr: ac.sampleRate };
    setTimeout(runAnalysis, 30);
  }

  function runAnalysis() {
    if (!audio || audio.samples.length < audio.sr * 0.3) {
      $('liveNote').textContent = '—';
      $('liveInfo').textContent = 'Kayıt çok kısa. Tekrar dene.';
      return;
    }
    result = A.analyze(audio.samples, audio.sr);
    applySnap();
    var n = notes.length;
    $('liveNote').textContent = n ? n + ' nota' : '—';
    $('liveInfo').textContent = n ? 'Hazır! Aşağıdan enstrüman seçip çal.' :
      'Nota bulamadım. Biraz daha yüksek sesle, “na-na” diye tekrar dene.';
    ['playBtn', 'playOrig', 'playBoth', 'stopBtn', 'dlMidi'].forEach(function (id) { $(id).disabled = false; });
    if (!n) { $('playBtn').disabled = true; $('playBoth').disabled = true; $('dlMidi').disabled = true; }
    getInstrument(sel.value);
  }

  function applySnap() {
    if (!result) return;
    var base = result.notes.map(function (n) { return Object.assign({}, n); });
    notes = $('snapKey').checked ? A.snapToKey(base, result.key) : base;
    selected = -1;
    $('keyInfo').textContent = result.key && notes.length >= 3 ? '· Ton: ' + result.key.name + ' (tahmini)' : '';
    render();
  }
  $('snapKey').addEventListener('change', applySnap);
  $('showCurve').addEventListener('change', function () { render(); });

  // ---------- Çizim ----------
  var canvas = $('roll'), ctx = canvas.getContext('2d');
  var geo = null;

  function isBlack(m) { return [1, 3, 6, 8, 10].indexOf(((m % 12) + 12) % 12) >= 0; }

  function render(skipStrip) {
    var has = result && (notes.length || result.track.frames.some(function (f) { return f.midi != null; }));
    $('emptyMsg').classList.toggle('hidden', !!has);
    $('rollWrap').classList.toggle('hidden', !has);
    if (!skipStrip) { renderStrip(); renderEdit(); }
    if (!has) return;

    var frames = result.track.frames, tune = result.tune;
    var lo = 200, hi = -1;
    notes.forEach(function (n) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); });
    frames.forEach(function (f) { if (f.midi != null) { var m = f.midi - tune; lo = Math.min(lo, Math.floor(m)); hi = Math.max(hi, Math.ceil(m)); } });
    lo -= 2; hi += 2;
    while (hi - lo < 12) { lo--; hi++; }
    var rowH = 18, left = 44;
    var dur = audio.samples.length / audio.sr;
    var pps = 110 * zoom;
    var wrapW = $('rollWrap').clientWidth || 340;
    var W = Math.max(wrapW, left + dur * pps + 20);
    var H = (hi - lo + 1) * rowH;
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    geo = { lo: lo, hi: hi, rowH: rowH, left: left, pps: pps, W: W, H: H };
    var y = function (m) { return (hi - m) * rowH; };

    // satırlar
    for (var m = lo; m <= hi; m++) {
      ctx.fillStyle = isBlack(m) ? '#0d0c12' : '#16141d';
      ctx.fillRect(0, y(m), W, rowH);
      if (((m % 12) + 12) % 12 === 0) {
        ctx.fillStyle = '#2c2738'; ctx.fillRect(0, y(m) + rowH - 1, W, 1);
      }
    }
    // saniye çizgileri
    ctx.fillStyle = '#221f2c';
    for (var s = 0; s <= dur; s += 1) ctx.fillRect(left + s * pps, 0, 1, H);
    // sol etiketler
    ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
    for (m = lo; m <= hi; m++) {
      if (isBlack(m)) continue;
      ctx.fillStyle = ((m % 12) + 12) % 12 === 0 ? '#d8d0ea' : '#6f6886';
      ctx.fillText(A.noteName(m), 4, y(m) + rowH / 2);
    }
    // notalar
    notes.forEach(function (n, i) {
      var x0 = left + n.start * pps, x1 = left + n.end * pps;
      var active = playPos >= n.start && playPos < n.end;
      ctx.fillStyle = i === selected ? '#7ad7c3' : active ? '#fff1d6' : '#ffb35c';
      roundRect(x0, y(n.midi) + 2, Math.max(4, x1 - x0 - 2), rowH - 4, 4);
      if (x1 - x0 > 26) {
        ctx.fillStyle = '#2a1700';
        ctx.fillText(A.noteName(n.midi, false), x0 + 4, y(n.midi) + rowH / 2 + 0.5);
      }
    });
    // ses eğrisi
    if ($('showCurve').checked) {
      ctx.strokeStyle = 'rgba(122,215,195,0.8)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); var pen = false;
      frames.forEach(function (f) {
        if (f.midi == null) { pen = false; return; }
        var px = left + f.t * pps, py = y(f.midi - tune) + rowH / 2;
        if (!pen) { ctx.moveTo(px, py); pen = true; } else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    // oynatma çizgisi
    if (playPos >= 0) {
      ctx.fillStyle = '#ff7a59';
      ctx.fillRect(left + playPos * pps, 0, 2, H);
    }
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.fill();
  }

  function renderStrip() {
    var strip = $('noteStrip');
    strip.innerHTML = '';
    notes.forEach(function (n, i) {
      var c = document.createElement('span');
      c.className = 'chip' + (i === selected ? ' sel' : '') + (playPos >= n.start && playPos < n.end ? ' play' : '');
      c.textContent = A.noteName(n.midi);
      c.addEventListener('click', function () { selectNote(i, true); });
      strip.appendChild(c);
    });
  }
  function updateStripPlaying() {
    var chips = $('noteStrip').children;
    for (var i = 0; i < chips.length && i < notes.length; i++) {
      var n = notes[i];
      chips[i].classList.toggle('play', playPos >= n.start && playPos < n.end);
    }
  }
  function renderEdit() {
    var e = $('edit');
    if (selected < 0 || !notes[selected]) { e.classList.remove('show'); return; }
    e.classList.add('show');
    var n = notes[selected];
    $('selInfo').textContent = A.noteName(n.midi) + ' (' + A.noteNameEn(n.midi) + ')';
  }

  function selectNote(i, preview) {
    selected = selected === i ? -1 : i;
    render();
    if (preview && selected >= 0) previewNote(notes[selected].midi);
  }
  function previewNote(midi) {
    ensureAC();
    var tr = +$('trans').value;
    getInstrument(sel.value).then(function (inst) { inst.play(midi + tr, ac.currentTime + 0.02, { duration: 0.45 }); });
  }

  canvas.addEventListener('click', function (ev) {
    if (!geo) return;
    var r = canvas.getBoundingClientRect();
    var x = ev.clientX - r.left, yy = ev.clientY - r.top;
    var t = (x - geo.left) / geo.pps;
    var m = geo.hi - Math.floor(yy / geo.rowH);
    var hit = -1;
    notes.forEach(function (n, i) { if (t >= n.start - 0.03 && t <= n.end + 0.03 && Math.abs(n.midi - m) <= 1) hit = i; });
    if (hit >= 0) selectNote(hit, true);
    else if (selected >= 0) { selected = -1; render(); }
  });

  $('noteUp').addEventListener('click', function () { if (selected >= 0) { notes[selected].midi++; render(); previewNote(notes[selected].midi); } });
  $('noteDown').addEventListener('click', function () { if (selected >= 0) { notes[selected].midi--; render(); previewNote(notes[selected].midi); } });
  $('noteDel').addEventListener('click', function () { if (selected >= 0) { notes.splice(selected, 1); selected = -1; render(); } });
  $('zoomIn').addEventListener('click', function () { zoom = Math.min(4, zoom * 1.4); render(); });
  $('zoomOut').addEventListener('click', function () { zoom = Math.max(0.3, zoom / 1.4); render(); });
  window.addEventListener('resize', function () { if (result) render(); });

  // ---------- Çalma ----------
  $('speed').addEventListener('input', function () { $('speedVal').textContent = (+this.value).toFixed(2).replace(/0$/, '') + '×'; });
  $('trans').addEventListener('input', function () { var v = +this.value; $('transVal').textContent = (v > 0 ? '+' : '') + v + ' yarım ton'; });

  $('playBtn').addEventListener('click', function () { play(true, false); });
  $('playOrig').addEventListener('click', function () { play(false, true); });
  $('playBoth').addEventListener('click', function () { play(true, true); });
  $('stopBtn').addEventListener('click', stopPlay);

  function play(withInst, withOrig) {
    if (!audio) return;
    ensureAC();
    stopPlay();
    var speed = +$('speed').value, tr = +$('trans').value;
    var p = withInst ? getInstrument(sel.value) : Promise.resolve(null);
    p.then(function (inst) {
      var t0 = ac.currentTime + 0.12;
      var end = 0;
      if (inst) {
        notes.forEach(function (n) {
          inst.play(n.midi + tr, t0 + n.start / speed, { duration: Math.max(0.08, (n.end - n.start) / speed) });
          end = Math.max(end, n.end);
        });
      }
      var src = null;
      if (withOrig) {
        var buf = ac.createBuffer(1, audio.samples.length, audio.sr);
        buf.getChannelData(0).set(audio.samples);
        src = ac.createBufferSource(); src.buffer = buf; src.playbackRate.value = speed;
        var g = ac.createGain(); g.gain.value = withInst ? 0.8 : 1.3;
        src.connect(g); g.connect(ac.destination);
        src.start(t0);
        end = Math.max(end, audio.samples.length / audio.sr);
      }
      playing = { t0: t0, speed: speed, end: end, inst: inst, src: src, raf: 0 };
      tick();
    });
  }

  function tick() {
    if (!playing) return;
    var pos = (ac.currentTime - playing.t0) * playing.speed;
    if (pos > playing.end + 0.3) { stopPlay(); return; }
    playPos = Math.max(0, pos);
    render2();
    playing.raf = requestAnimationFrame(tick);
  }
  // oynatma sırasında hafif çizim + otomatik kaydırma
  var lastDraw = 0;
  function render2() {
    var now = performance.now();
    if (now - lastDraw < 33) return;
    lastDraw = now;
    if (geo) {
      var wrap = $('rollWrap'), x = geo.left + playPos * geo.pps;
      if (x > wrap.scrollLeft + wrap.clientWidth * 0.8 || x < wrap.scrollLeft) wrap.scrollLeft = x - wrap.clientWidth * 0.2;
    }
    render(true);
    updateStripPlaying();
  }

  function stopPlay() {
    if (!playing) return;
    cancelAnimationFrame(playing.raf);
    try { if (playing.inst) playing.inst.stop(); } catch (e) {}
    try { if (playing.src) playing.src.stop(); } catch (e) {}
    playing = null;
    playPos = -1;
    if (result) render();
  }

  // ---------- MIDI ----------
  $('dlMidi').addEventListener('click', function () {
    if (!notes.length) return;
    var prog = 0;
    INSTRUMENTS.forEach(function (it) { if (it[0] === sel.value) prog = it[2]; });
    var bytes = A.toMidi(notes, prog, { speed: +$('speed').value, transpose: +$('trans').value });
    var blob = new Blob([bytes], { type: 'audio/midi' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'melodi.mid';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });
})();
