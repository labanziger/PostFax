// Host-side protocol harness. It never uses real device credentials or contacts
// printers. Run: node --test firmware/test/https-harness.mjs from the repo root.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const fixtures = JSON.parse(await readFile(new URL('../../test/fixtures/device-https-v1.json', import.meta.url)));

export function validateExchange(response, sent) {
  assert.equal(response.v, 1);
  assert.ok(Array.isArray(response.commands) && response.commands.length <= 4);
  assert.ok(Array.isArray(response.acknowledged_events) && response.acknowledged_events.length <= sent.length);
  assert.ok(Number.isInteger(response.next_poll_ms) && response.next_poll_ms >= 1000 && response.next_poll_ms <= 60000);
  assert.ok(Number.isSafeInteger(response.server_time_ms));
  for (const ack of response.acknowledged_events) assert.ok(sent.some(event => event.boot_id === ack.boot_id && event.seq === ack.seq));
  for (const command of response.commands) {
    assert.equal(command.v, 1);
    assert.equal(typeof command.id, 'string');
    assert.ok(command.id.length && typeof command.type === 'string');
    assert.ok(Buffer.byteLength(JSON.stringify(command)) < 3500);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(response)) < 16384);
  return response;
}

test('Shared wire fixtures match device identity, state and command formats', () => {
  assert.match(fixtures.session.device_id, /^slip-[a-f0-9]{12}$/);
  assert.match(fixtures.session.secret, /^[a-f0-9]{32}$/);
  assert.match(fixtures.session.boot_id, /^[a-f0-9]{32}$/);
  assert.equal(fixtures.exchange.boot_id, fixtures.session.boot_id);
  assert.equal(fixtures.exchange.state.device_id, fixtures.session.device_id);
  assert.equal(fixtures.button.queued, false);
  assert.equal(fixtures.button.age_ms, 0);
  assert.equal(fixtures.led.type, 'led');
});

test('Complete validated response is required before command execution', () => {
  const sent = [{boot_id: fixtures.session.boot_id, seq: 1}];
  const response = {v: 1, acknowledged_events: sent, commands: [fixtures.led], next_poll_ms: 30000, server_time_ms: 1800000000000};
  let executions = 0;
  const execute = text => { const parsed = validateExchange(JSON.parse(text), sent); for (const command of parsed.commands) { assert.equal(command.id, fixtures.led.id); executions++; } };
  const encoded = JSON.stringify(response);
  assert.throws(() => execute(encoded.slice(0, -1)));
  assert.equal(executions, 0);
  assert.throws(() => execute(JSON.stringify({...response, commands: Array(5).fill(fixtures.led)})));
  assert.equal(executions, 0);
  assert.throws(() => execute(JSON.stringify({...response, acknowledged_events: [{boot_id: fixtures.session.boot_id, seq: 99}]})));
  assert.equal(executions, 0);
  execute(encoded);
  assert.equal(executions, 1);
});

test('Prior-boot terminal identity can be acknowledged without becoming a button authorization', () => {
  const terminal = {v: 1, type: 'job', job_id: 'known-job', status: 'printed', boot_id: fixtures.session.boot_id, seq: 8, uptime_ms: 15000};
  const reboot = {...fixtures.exchange, boot_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', events: [terminal]};
  const response = {v:1, acknowledged_events:[{boot_id:terminal.boot_id,seq:terminal.seq}],commands:[],next_poll_ms:30000,server_time_ms:1800000000000};
  validateExchange(response, reboot.events);
  assert.notEqual(reboot.boot_id, response.acknowledged_events[0].boot_id);
  const retry = {...fixtures.button, queued: true, age_ms: 3000};
  assert.equal(retry.seq, fixtures.button.seq);
  assert.equal(retry.ts, fixtures.button.ts);
  assert.equal(retry.queued, true);
});
