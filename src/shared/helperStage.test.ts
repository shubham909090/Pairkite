import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HELPER_STAGES, helperStageHint, parseHelperStage } from './helperStage';

test('parseHelperStage accepts only allowlisted codes', () => {
  for (const stage of HELPER_STAGES) assert.equal(parseHelperStage(stage), stage);
  for (const bad of [undefined, null, 1, {}, ['ready'], '', 'READY', 'ready ', 'WH1-abc', 'failed: peer-unavailable', 'toString', 'constructor']) {
    assert.equal(parseHelperStage(bad), undefined);
  }
});

test('every stage has a brief, internet-focused hint that never mentions Wi-Fi', () => {
  for (const stage of HELPER_STAGES) {
    const hint = helperStageHint(stage);
    assert.ok(hint.length < 260, stage);
    assert.doesNotMatch(hint, /wi-?fi|same network|local network/i);
    assert.match(hint, /Never ask for or share the invite code\.$/);
  }
  assert.match(helperStageHint('ready'), /press Join/);
  assert.match(helperStageHint('failed_invite'), /fresh invite/);
  assert.match(helperStageHint('reconnecting'), /paused/);
  assert.match(helperStageHint('lost'), /Allow again/);
});
