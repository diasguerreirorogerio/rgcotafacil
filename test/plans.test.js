'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/core/plans');
const { plansFromEnv } = require('../src/config');

const now = new Date('2026-12-11T15:00:00Z');

test('padrões dos planos', () => {
  const p = P.defaultPlans();
  assert.equal(p.gratis.quotesPerMonth, 5);
  assert.equal(p.gratis.users, 1);
  assert.equal(p.pro.quotesPerMonth, null);
  assert.equal(p.pro.users, 5);
  assert.equal(p.pro.priceCents, 3990);
  assert.equal(p.pro.days, 30);
});

test('limites vêm do ambiente', () => {
  const p = plansFromEnv({ FREE_QUOTES_PER_MONTH: '3', PRO_USERS: '10', PRO_PRICE: '59,90', PRO_DAYS: '31' });
  assert.equal(p.gratis.quotesPerMonth, 3);
  assert.equal(p.pro.users, 10);
  assert.equal(p.pro.priceCents, 5990);
  assert.equal(p.pro.days, 31);
  assert.equal(plansFromEnv({ FREE_QUOTES_PER_MONTH: 'x' }).gratis.quotesPerMonth, 5);
});

test('mês no fuso de São Paulo', () => {
  assert.equal(P.monthKey(new Date('2026-12-01T02:00:00Z')), '2026-11'); // ainda 30/11 às 23h em SP
  assert.equal(P.monthKey(new Date('2026-12-01T03:00:00Z')), '2026-12');
});

test('plano efetivo vence sozinho', () => {
  assert.equal(P.effectivePlan(null, now), 'gratis');
  assert.equal(P.effectivePlan({ plan: 'pro', current_period_end: '2026-12-20 00:00:00' }, now), 'pro');
  assert.equal(P.effectivePlan({ plan: 'pro', current_period_end: '2026-12-11 14:59:59' }, now), 'gratis');
  assert.equal(P.effectivePlan({ plan: 'pro', current_period_end: null }, now), 'pro');
});

test('renovar soma ao vencimento; vencido conta de agora', () => {
  assert.equal(P.extendPeriod('2026-12-20 00:00:00', now, 30), '2027-01-19 00:00:00');
  assert.equal(P.extendPeriod('2026-12-01 00:00:00', now, 30), '2027-01-10 15:00:00');
  assert.equal(P.extendPeriod(null, now, 30), '2027-01-10 15:00:00');
});

test('limite de cotações, acessos e aviso de renovação', () => {
  const free = P.defaultPlans().gratis;
  const pro = P.defaultPlans().pro;
  assert.equal(P.canCreateQuote(free, 4), true);
  assert.equal(P.canCreateQuote(free, 5), false);
  assert.equal(P.canCreateQuote(pro, 9999), true);
  assert.equal(P.seatAllowed(free, 0), false);
  assert.equal(P.seatAllowed(pro, 3), true);
  assert.equal(P.seatAllowed(pro, 4), false);
  assert.equal(P.shouldRenew({ plan: 'pro', current_period_end: '2026-12-15 00:00:00' }, now), true);
  assert.equal(P.shouldRenew({ plan: 'pro', current_period_end: '2026-12-30 00:00:00' }, now), false);
  assert.equal(P.daysLeft({ plan: 'pro', current_period_end: '2026-12-15 00:00:00' }, now), 4);
});
