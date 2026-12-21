import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate } from '../src/quickActions.ts';
import { snapshot, changes, assess } from '../src/networkInsights.ts';
import { maskContacts } from '../src/ocrPrivacy.ts';

test('calculator supports precedence, unary signs, decimal arithmetic and parentheses', () => {
  assert.equal(calculate('=(52+3)×4.5'), '247.5');
  assert.equal(calculate('1+3*-2÷4'), '-0.5');
  assert.equal(calculate('0.1 + 0.2'), '0.3');
});
test('calculator rejects invalid input without executing expressions', () => {
  for (const q of ['Math.pow(2,3)', '1/(1/0)', '(1+2', '5/0', '1 3+1', '1+'.repeat(180)])
    assert.equal(calculate(q), undefined);
});
const base = {
  clients: 'TAG',
  proxy: '关闭',
  routes: 'utun3',
  diagnostics: ['DNS：默认', '自定义服务（地址已隐藏） · 可达 · HTTP 403'],
  web: 'HTTP 200',
  system: 'HTTP 200',
  domestic: 'HTTP 200',
  gateway: '可用',
  link: '连接',
  preview: ['192.0.2.1'],
  network: 'local-only',
};
test('network comparison excludes private context, preview and unrecognized fields', () => {
  const sample = snapshot(base);
  assert(!JSON.stringify(sample).includes('192.0.2.1'));
  assert(!JSON.stringify(sample).includes('local-only'));
  assert.deepEqual(changes(sample, snapshot({ ...base, clients: 'TAGv2' })), [['客户端', 'TAG', 'TAGv2']]);
});
test('VPN advice separates website success, tunnel routing and service authorization', () => {
  const report = assess(base, 'vpn');
  assert(report.summary.includes('2 / 2'));
  assert(report.summary.includes('需授权'));
  assert(!report.summary.includes('登录成功'));
  assert(assess({ ...base, proxy: '拒绝连接' }, 'direct').hints.some((h) => h.includes('轻度修复')));
});
test('masking replaces matching email and mobile text without changing a reference number', () => {
  assert.equal(maskContacts('a.b@example.org +86 138-0000-0000 3138000000001'), '[邮箱] [手机号] 3138000000001');
});
