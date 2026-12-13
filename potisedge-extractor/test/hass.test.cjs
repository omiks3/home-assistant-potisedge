const test = require('node:test');
const assert = require('node:assert');

const {fetchHomeAssistantTimeZone} = require('../build/src/hass.js');

test('without a token there is nothing to ask', async () => {
  assert.strictEqual(await fetchHomeAssistantTimeZone(undefined), undefined);
});

test('a supervisor that cannot be reached does not stop the add-on', async () => {
  // there is no supervisor on this machine, so the call must simply fail
  const result = await fetchHomeAssistantTimeZone('a-token');
  assert.strictEqual(result, undefined);
});
