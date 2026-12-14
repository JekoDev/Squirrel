import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DomainError, formatQuantity, lineNetMinor, parseMoneyMinor, parseQuantity, planMovement, taxMinor } from '../packages/domain/src/index.ts';

test('money parsing and tax arithmetic stay in exact integer minor units', () => {
  assert.equal(parseMoneyMinor('19.99', 'EUR'), 1999);
  assert.equal(parseMoneyMinor('1.2', 'USD'), 120);
  assert.equal(parseMoneyMinor('1200', 'JPY'), 1200);
  assert.equal(lineNetMinor(103, 1500), 155);
  assert.equal(taxMinor(155, 1900), 29);
  assert.throws(() => parseMoneyMinor('1.001', 'EUR'), (error) => error instanceof DomainError && error.code === 'INVALID_MONEY_AMOUNT');
  assert.throws(() => parseMoneyMinor('1.1', 'JPY'), (error) => error instanceof DomainError && error.code === 'INVALID_MONEY_AMOUNT');
  assert.throws(() => parseMoneyMinor('1,25', 'EUR'), DomainError);
  assert.throws(() => taxMinor(100, 10_001), DomainError);
});

test('quantity parsing uses exact thousandths and formatting is stable', () => {
  assert.equal(parseQuantity('1.25'), 1250);
  assert.equal(parseQuantity('0.001'), 1);
  assert.equal(formatQuantity(1250), '1.25');
  assert.equal(formatQuantity(-3000), '-3');
  assert.equal(parseQuantity('0', { allowZero: true }), 0);
});

test('quantity parsing rejects ambiguous and out-of-range values', () => {
  for (const value of ['01', '-1', '1,2', '1.2345', 'Infinity', '0']) {
    assert.throws(() => parseQuantity(value), DomainError);
  }
  assert.throws(() => parseQuantity('9000000000001'));
});

test('transfer plans enforce availability and conserve exact stock', () => {
  const deltas = planMovement({
    kind: 'transfer', quantityMilli: 2500, sourceBalanceMilli: 7000, sourceReservedMilli: 3000,
    sourceLocationId: 'from', destinationLocationId: 'to',
  });
  assert.deepEqual(deltas, [
    { locationId: 'from', onHandDeltaMilli: -2500, reservedDeltaMilli: 0 },
    { locationId: 'to', onHandDeltaMilli: 2500, reservedDeltaMilli: 0 },
  ]);
  assert.equal(deltas.reduce((total, delta) => total + delta.onHandDeltaMilli, 0), 0);
  assert.throws(() => planMovement({
    kind: 'transfer', quantityMilli: 4500, sourceBalanceMilli: 7000, sourceReservedMilli: 3000,
    sourceLocationId: 'from', destinationLocationId: 'to',
  }), (error) => error instanceof DomainError && error.code === 'INSUFFICIENT_AVAILABLE_STOCK');
});

test('picking transfers both on-hand and reservation to dispatch staging', () => {
  assert.deepEqual(planMovement({
    kind: 'transfer', quantityMilli: 2000, sourceBalanceMilli: 9000, sourceReservedMilli: 3000,
    sourceLocationId: 'pick-face', destinationLocationId: 'shipping',
    consumesReservation: true, transfersReservation: true,
  }), [
    { locationId: 'pick-face', onHandDeltaMilli: -2000, reservedDeltaMilli: -2000 },
    { locationId: 'shipping', onHandDeltaMilli: 2000, reservedDeltaMilli: 2000 },
  ]);
  assert.throws(() => planMovement({
    kind: 'shipment', quantityMilli: 1000, sourceBalanceMilli: 5000, sourceReservedMilli: 3000,
    sourceLocationId: 'pick-face', destinationLocationId: null,
    consumesReservation: false, transfersReservation: true,
  }), (error) => error instanceof DomainError && error.code === 'INVALID_RESERVATION_TRANSFER');
});

test('shipment consumes the selected reservation and rejects an invalid destination', () => {
  assert.deepEqual(planMovement({
    kind: 'shipment', quantityMilli: 3000, sourceBalanceMilli: 9000, sourceReservedMilli: 3000,
    sourceLocationId: 'pick-face', destinationLocationId: null, consumesReservation: true,
  }), [{ locationId: 'pick-face', onHandDeltaMilli: -3000, reservedDeltaMilli: -3000 }]);
  assert.throws(() => planMovement({
    kind: 'shipment', quantityMilli: 1000, sourceBalanceMilli: 9000, sourceReservedMilli: 3000,
    sourceLocationId: 'pick-face', destinationLocationId: 'storage',
  }), (error) => error instanceof DomainError && error.code === 'INVALID_DESTINATION');
});

test('cycle count adjustments plan positive gains and negative losses at one location', () => {
  assert.deepEqual(planMovement({
    kind: 'count_adjustment', quantityMilli: 2000, sourceBalanceMilli: 0, sourceReservedMilli: 0,
    sourceLocationId: null, destinationLocationId: 'storage',
  }), [{ locationId: 'storage', onHandDeltaMilli: 2000, reservedDeltaMilli: 0 }]);
  assert.deepEqual(planMovement({
    kind: 'count_adjustment', quantityMilli: 1000, sourceBalanceMilli: 4000, sourceReservedMilli: 0,
    sourceLocationId: 'storage', destinationLocationId: null,
  }), [{ locationId: 'storage', onHandDeltaMilli: -1000, reservedDeltaMilli: 0 }]);
  assert.throws(() => planMovement({
    kind: 'count_adjustment', quantityMilli: 1000, sourceBalanceMilli: 4000, sourceReservedMilli: 0,
    sourceLocationId: 'storage', destinationLocationId: 'other',
  }), (error) => error instanceof DomainError && error.code === 'INVALID_COUNT_ADJUSTMENT');
});
