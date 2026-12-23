// Shop-style price tag («ملصق السعر») pinned on the furniture in the result image, Ouda-style:
// a pin on the product, a card with name + price, and a «شراء» button underneath.
// Pure geometry (tagAnchor) is shared with the tests; drawing helpers bake the tag into the download.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const fmtDzd = (n) => new Intl.NumberFormat('fr-DZ').format(Math.round(Number(n) || 0)) + ' دج';

/**
 * Where to pin the tag, as fractions of the image (0..1).
 * placement: product rect in image px {x,y,w,h}; canvas: {width,height}.
 * The pin sits on the product's upper part; the card goes above it, or below when there is no room.
 */
export function tagAnchor(placement, canvas) {
  const W = Math.max(1, canvas?.width || 1), H = Math.max(1, canvas?.height || 1);
  if (!placement || !(placement.w > 0) || !(placement.h > 0)) return { x: 0.5, y: 0.35, below: false };
  const cx = (placement.x + placement.w / 2) / W;
  const pinY = (placement.y + placement.h * 0.22) / H;
  return { x: clamp(cx, 0.14, 0.86), y: clamp(pinY, 0.04, 0.96), below: pinY < 0.3 };
}

/** Is the pin hidden under the «قبل» side of the compare slider (before covers the left v%)? */
export function coveredByBefore(anchor, sliderPct) { return anchor.x * 100 < Number(sliderPct); }

/** Draw the tag onto a 2D context at the anchor (used for the downloadable image). */
export function drawPriceTag(ctx, W, H, anchor, { name, priceDzd, buyLabel = 'شراء' }) {
  const s = Math.max(0.6, Math.min(2.2, W / 900));
  const px = anchor.x * W, py = anchor.y * H;
  const font = '"Tajawal", system-ui, sans-serif';
  ctx.save();
  ctx.direction = 'rtl'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const title = String(name || '');
  const price = fmtDzd(priceDzd);
  ctx.font = `600 ${15 * s}px ${font}`; const tw = ctx.measureText(title).width;
  ctx.font = `800 ${20 * s}px ${font}`; const pw = ctx.measureText(price).width;
  const cw = Math.min(W * 0.62, Math.max(tw, pw) + 34 * s), ch = 96 * s, r = 12 * s, gap = 16 * s;
  const cx = clamp(px, cw / 2 + 6, W - cw / 2 - 6);
  const top = anchor.below ? py + gap : py - gap - ch;
  // stem + pin
  ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2 * s;
  ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, anchor.below ? top : top + ch); ctx.stroke();
  ctx.beginPath(); ctx.arc(px, py, 7 * s, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 4 * s, 0, Math.PI * 2); ctx.fillStyle = '#c9a96e'; ctx.fill();
  // card
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 14 * s; ctx.shadowOffsetY = 4 * s;
  roundRect(ctx, cx - cw / 2, top, cw, ch, r); ctx.fillStyle = 'rgba(255,255,255,.96)'; ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#2a2620'; ctx.font = `600 ${15 * s}px ${font}`;
  ctx.fillText(ellipsize(ctx, title, cw - 20 * s), cx, top + 20 * s);
  ctx.fillStyle = '#1a140a'; ctx.font = `800 ${20 * s}px ${font}`; ctx.fillText(price, cx, top + 45 * s);
  // buy button
  const bw = cw - 20 * s, bh = 26 * s, by = top + ch - bh - 8 * s;
  const g = ctx.createLinearGradient(0, by, 0, by + bh); g.addColorStop(0, '#e3c891'); g.addColorStop(1, '#c9a96e');
  roundRect(ctx, cx - bw / 2, by, bw, bh, bh / 2); ctx.fillStyle = g; ctx.fill();
  ctx.fillStyle = '#1a140a'; ctx.font = `700 ${14 * s}px ${font}`; ctx.fillText(`🛒 ${buyLabel}`, cx, by + bh / 2 + 1);
  ctx.restore();
}

/** Result image + tag baked in, as a JPEG data URL. */
export async function bakePriceTag(srcDataUrl, anchor, info) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = srcDataUrl; });
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
  try { await document.fonts?.load?.('700 16px Tajawal'); } catch { /* font optional */ }
  drawPriceTag(ctx, c.width, c.height, anchor, info);
  return c.toDataURL('image/jpeg', 0.92);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function ellipsize(ctx, t, max) {
  if (ctx.measureText(t).width <= max) return t;
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}

/** Order total for the buy sheet (price + delivery fee). */
export function orderTotal(item) { return (Number(item?.priceDzd) || 0) + (Number(item?.delivery?.feeDzd) || 0); }

/** Validate the demo order form; returns an Arabic error or null. Algerian mobile: 05/06/07 + 8 digits. */
export function validateOrder({ name, phone, address }) {
  if (!String(name || '').trim() || String(name).trim().length < 2) return 'أدخل الاسم الكامل.';
  const p = String(phone || '').replace(/[\s.-]/g, '').replace(/^\+213/, '0').replace(/^00213/, '0');
  if (!/^0[567]\d{8}$/.test(p)) return 'رقم الهاتف غير صحيح (مثال: 0550 12 34 56).';
  if (!String(address || '').trim()) return 'أدخل العنوان (البلدية / الحي).';
  return null;
}
