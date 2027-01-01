const crypto = require('crypto');

function makeId(length = 8) {
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) result += characters[crypto.randomInt(characters.length)];
  return result;
}

function sanitizeFilename(name) {
  const clean = String(name || 'file')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9-._]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+/, '');
  return clean || 'file';
}

function parseMimeTypes(mimeString) {
  if (Array.isArray(mimeString)) return mimeString;
  try {
    const parsed = JSON.parse(String(mimeString || '[]').replace(/'/g, '"'));
    return Array.isArray(parsed) ? parsed.map((t) => String(t).toLowerCase()) : [];
  } catch {
    return [];
  }
}

function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = { makeId, sanitizeFilename, parseMimeTypes, timingSafeEqualString };
