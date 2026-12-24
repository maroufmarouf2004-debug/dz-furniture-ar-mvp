// Camera piece picker («شريط القطع»): a horizontal snap carousel in a bottom sheet over the camera.
// Scrolling snaps one piece to the centre → it is tried at once, with a gear/ratchet «طقطقة» sound and a
// tiny vibration per notch. Swipe a piece up (or tap the centred one) to drop it into the room.
// Each tile carries a colour badge: dots for the colours the shop has for that piece.

/** Index of the tile whose centre is nearest the strip's centre. */
export function nearestIndex(centers, mid) {
  let best = -1, bd = Infinity;
  centers.forEach((c, i) => { const d = Math.abs(c - mid); if (d < bd) { bd = d; best = i; } });
  return best;
}

/** Colours to show on a tile: shop colours, else the item's main colour. Max `max` dots + "+n". */
export function colorBadge(item, max = 4) {
  const list = Array.isArray(item.colors) && item.colors.length ? item.colors : (item.color ? [{ name: '', hex: item.color }] : []);
  return { dots: list.slice(0, max), more: Math.max(0, list.length - max), total: list.length };
}

/** A swipe counts as «up» when it rises ≥ minUp px and mostly vertically. */
export function isSwipeUp(dx, dy, minUp = 36) { return -dy >= minUp && Math.abs(dy) > Math.abs(dx) * 1.3; }

// ---- gear tick (Web Audio, synthesised: no asset) ----
let ctx = null;
function audio() {
  if (!ctx) { const A = window.AudioContext || window.webkitAudioContext; if (!A) return null; ctx = new A(); }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
/** Short metallic click-clack like a ratchet gear notch. */
export function gearTick(strong = false) {
  const a = audio(); if (!a) return;
  const t = a.currentTime;
  const burst = (at, freq, gain, dur) => {
    const len = Math.ceil(a.sampleRate * dur), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
    const src = a.createBufferSource(); src.buffer = buf;
    const bp = a.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = 9;
    const g = a.createGain(); g.gain.value = gain;
    src.connect(bp).connect(g).connect(a.destination); src.start(at);
  };
  burst(t, 3200, strong ? 0.9 : 0.6, 0.018);       // tooth hits
  burst(t + 0.022, 1700, strong ? 0.5 : 0.32, 0.03); // pawl drops
  const o = a.createOscillator(), g = a.createGain();  // tiny metallic ring
  o.type = 'triangle'; o.frequency.value = strong ? 880 : 1240;
  g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + 0.08);
}

export class PiecePicker {
  constructor({ root, strip, items, onPick, onPlace, soundKey = 'dari-ar-tick' }) {
    this.root = root; this.strip = strip; this.items = items; this.onPick = onPick; this.onPlace = onPlace;
    this.soundKey = soundKey; this.index = -1; this.silent = true;
    this.sound = localStorage.getItem(soundKey) !== '0';
    this.render();
    let raf = 0;
    strip.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => this._onScroll()); }, { passive: true });
    let settle = 0;
    strip.addEventListener('scroll', () => { clearTimeout(settle); settle = setTimeout(() => this._settled(), 140); }, { passive: true });
  }

  render() {
    this.strip.innerHTML = '';
    this.tiles = this.items.map((it, i) => {
      const b = colorBadge(it);
      const el = document.createElement('div');
      el.className = 'pk-tile'; el.dataset.i = i; el.setAttribute('role', 'button');
      el.innerHTML = `
        <span class="pk-colors" title="${b.total} ألوان متوفرة">${b.dots.map((c) => `<i style="background:${c.hex}" title="${c.name}"></i>`).join('')}${b.more ? `<b>+${b.more}</b>` : ''}</span>
        <img src="${it.cutout || it.image}" alt="" loading="lazy" draggable="false" />
        <span class="pk-up">︽</span>
        <span class="pk-name">${it.name}</span>`;
      this._bindTile(el, i);
      this.strip.appendChild(el);
      return el;
    });
  }

  _bindTile(el, i) {
    let sx = 0, sy = 0, down = false, moved = false;
    el.addEventListener('pointerdown', (e) => { down = true; moved = false; sx = e.clientX; sy = e.clientY; });
    el.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dy = e.clientY - sy;
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(dy) > 8) moved = true;
      if (dy < 0) el.style.transform = `translateY(${Math.max(dy, -60)}px)`;
    });
    const end = (e) => {
      if (!down) return; down = false; el.style.transform = '';
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (isSwipeUp(dx, dy)) return this.place(i, el);
      if (!moved) { if (i === this.index) this.place(i, el); else this.scrollTo(i); }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', () => { down = false; el.style.transform = ''; });
  }

  place(i, el) {
    this.scrollTo(i);
    this._setIndex(i, true);
    el?.classList.remove('fly'); void el?.offsetWidth; el?.classList.add('fly');
    this.root.querySelector('.pk-hand')?.remove();
    localStorage.setItem('dari-ar-picker-seen', '1');
    if (this.sound) gearTick(true);
    navigator.vibrate?.(18);
    this.onPlace?.(this.items[i]);
  }

  scrollTo(i, smooth = true) {
    const t = this.tiles[i]; if (!t) return;
    this.strip.scrollTo({ left: t.offsetLeft - (this.strip.clientWidth - t.offsetWidth) / 2, behavior: smooth ? 'smooth' : 'auto' });
  }

  /** Select by id without sound (e.g. when the item changes elsewhere in the app). */
  sync(id) {
    const i = this.items.findIndex((x) => x.id === id);
    if (i < 0 || i === this.index) return;
    this.silent = true; this._mark(i); this.index = i; this.scrollTo(i, false);
    setTimeout(() => (this.silent = false), 250);
  }

  setSound(on) { this.sound = on; localStorage.setItem(this.soundKey, on ? '1' : '0'); if (on) gearTick(); }

  _onScroll() {
    const r = this.strip.getBoundingClientRect(), mid = r.left + r.width / 2;
    const i = nearestIndex(this.tiles.map((t) => { const b = t.getBoundingClientRect(); return b.left + b.width / 2; }), mid);
    if (i >= 0 && i !== this.index) {
      this._mark(i); this.index = i;
      if (!this.silent) { if (this.sound) gearTick(); navigator.vibrate?.(6); }
    }
  }
  _settled() { if (this.index >= 0 && this.items[this.index] && !this.silent) this.onPick?.(this.items[this.index]); this.silent = false; }
  _setIndex(i) { this._mark(i); this.index = i; }
  _mark(i) { this.tiles.forEach((t, k) => t.classList.toggle('on', k === i)); }
}
