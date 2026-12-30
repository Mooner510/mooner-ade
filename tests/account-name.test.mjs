import test from 'node:test';
import assert from 'node:assert/strict';
import { shortAccountName } from '../apps/web/src/account-name.ts';

const me = { id: 'a', label: 'mooner@example.com' };
test('폰의 계정 이름: @ 앞만 보이고, 앞부분이 겹치는 계정이 있으면 전체를 보인다', () => {
  assert.equal(shortAccountName(me, [me, { id: 'b', label: 'other@example.com' }]), 'mooner');
  assert.equal(shortAccountName(me, [me, { id: 'b', label: 'Mooner@company.com' }]), 'mooner@example.com');
  assert.equal(shortAccountName(me, [me, { id: 'b', label: '회사', identity: { email: 'mooner@company.com' } }]), 'mooner@example.com'); // 이름을 바꾼 계정도 메일로 비교
});
test('폰의 계정 이름: 목록을 아직 모르거나 메일이 아닌 이름은 그대로 둔다', () => {
  assert.equal(shortAccountName(me, null), 'mooner@example.com');
  assert.equal(shortAccountName({ id: 'k', label: '회사 키' }, []), '회사 키');
});
