function dataUrlToBuffer(dataUrl) {
  const m = /^data:(image\/[a-zA-Z+]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('INVALID_IMAGE');
  return { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
}
module.exports = { dataUrlToBuffer };
