# Mırıldan → Nota

Nota bilmeden, enstrüman olmadan: bir melodiyi mırıldan, uygulama notaları bulsun ve istediğin enstrümanla çalsın.

- 🎤 Mikrofondan kayıt, kayıt sırasında canlı nota göstergesi
- 🎼 Perde algılama (YIN) → notalara bölme, kişisel akort sapmasını düzeltme
- 🎹 Piyano rulosu + nota şeridi (Do, Re, Mi…), notaya dokunup ▲▼ ile düzeltme veya silme
- 🎯 "Gama oturt": tahmini tonu bulup falso notaları en yakın gam notasına çeker
- 🎻 25 enstrüman (piyano, gitar, keman, flüt, saz/sitar, akordeon, koro…), hız ve ton kaydırma
- 🎤+🎹 Kendi sesinle enstrümanı üst üste dinleme
- ⬇ MIDI dosyası olarak indirme (GarageBand, FL Studio, MuseScore vb.)

Her şey tarayıcıda çalışır; ses kaydı hiçbir sunucuya gönderilmez. Enstrüman sesleri
[midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts) (FluidR3_GM) üzerinden yüklenir.

## Yayınlama
Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)`.
Mikrofon yalnızca **https** üzerinde çalıştığı için GitHub Pages bunun için idealdir.

## Dosyalar
- `index.html` – arayüz
- `app.js` – kayıt, çizim, çalma, MIDI indirme
- `analyze.js` – perde algılama ve notaya bölme (Node'da da çalışır)
- `vendor/soundfont-player.min.js` – enstrüman örnekleyici (MIT)
