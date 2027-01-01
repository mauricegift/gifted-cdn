const test = require('node:test');
const assert = require('node:assert/strict');
const { makeId, sanitizeFilename, parseMimeTypes, timingSafeEqualString } = require('../api/utils');

test('makeId is alphanumeric and requested length', () => {
  assert.match(makeId(8), /^[A-Za-z0-9]{8}$/);
});
test('sanitizeFilename strips unsafe characters', () => {
  assert.equal(sanitizeFilename('my photo (1).jpg'), 'my-photo-1.jpg');
  assert.equal(sanitizeFilename('../../etc/passwd'), 'etcpasswd');
});
test('parseMimeTypes handles config format', () => {
  assert.deepEqual(parseMimeTypes("['image/png', 'IMAGE/JPG']"), ['image/png', 'image/jpg']);
  assert.deepEqual(parseMimeTypes('not json'), []);
});
test('timingSafeEqualString compares values', () => {
  assert.equal(timingSafeEqualString('secret', 'secret'), true);
  assert.equal(timingSafeEqualString('secret', 'other'), false);
});
