// Minimal MediaSource player for MP3ayri's streaming tests. Behaves like
// YouTube-style players: separate audio/video SourceBuffers fed with DASH
// segments, plus optional pre-roll "ad" (its own MediaSource), a quality switch
// mid-stream, and out-of-order appends (resume, then seek back to the start).
(async () => {
  const cfg = document.currentScript.dataset;
  const fmt = cfg.fmt || 'webm';
  const base = `/media/dash-${fmt}/`;
  const video = document.getElementById('player');
  const m = await (await fetch(base + 'manifest.json')).json();
  const pad = (n) => String(n).padStart(3, '0');
  const get = async (name) => new Uint8Array(await (await fetch(base + name)).arrayBuffer());
  const append = (sb, data) =>
    new Promise((resolve, reject) => {
      sb.addEventListener('updateend', resolve, { once: true });
      sb.addEventListener('error', reject, { once: true });
      sb.appendBuffer(data);
    });
  const [low, high] = m.video;
  const mimeOf = (r) => `${r.mime}; codecs="${r.codecs}"`;

  async function play(duration, videoPlan, audioPlan) {
    const ms = new MediaSource();
    video.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    ms.duration = duration;
    const vsb = ms.addSourceBuffer(mimeOf(low));
    const asb = ms.addSourceBuffer(mimeOf(m.audio));
    let rep = null;
    for (const [r, n] of videoPlan) {
      if (r !== rep) {
        await append(vsb, await get(`init-${r.id}.${m.ext}`));
        rep = r;
      }
      await append(vsb, await get(`chunk-${r.id}-${pad(n)}.${m.ext}`));
    }
    await append(asb, await get(`init-${m.audio.id}.${m.ext}`));
    for (const n of audioPlan) await append(asb, await get(`chunk-${m.audio.id}-${pad(n)}.${m.ext}`));
    ms.endOfStream();
    video.currentTime = 0;
    video.muted = true;
    await video.play().catch(() => {});
  }

  const N = m.segments;
  const all = Array.from({ length: N }, (_, i) => i + 1);
  if (cfg.ad === '1') {
    document.getElementById('state').textContent = 'Advertisement';
    await play(4, [[low, 1], [low, 2]], [1, 2]);
    await new Promise((r) => video.addEventListener('ended', r, { once: true }));
  }
  document.getElementById('state').textContent = 'Main video';
  const half = Math.floor(N / 2);
  // Quality switch: first half low, second half high.
  let plan = all.map((n) => [cfg.switch === '1' && n > half ? high : cfg.switch === '1' ? low : high, n]);
  // Resume: the second half arrives first, then the player seeks back to 0.
  if (cfg.resume === '1') plan = [...plan.slice(half), ...plan.slice(0, half)];
  const audio = cfg.resume === '1' ? [...all.slice(half), ...all.slice(0, half)] : all;
  await play(m.duration, plan, audio);
  document.getElementById('state').textContent = 'Main video playing';
})();
