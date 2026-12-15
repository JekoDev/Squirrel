import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lowStockProducts} from '../apps/web/src/stock-status.ts';

test('low stock uses available quantities across visible positions and includes the exact safety threshold',()=>{
  const row=(productId,available)=>({productId,available,reorderPoint:'0.2',safetyStock:'0.1'});
  const east=[row('A','0.1'),row('B','0.2'),row('C','0')];
  const west=[row('A','0.2'),row('B','0.101'),row('D','0.301')];
  assert.deepEqual([...lowStockProducts(east)],['A','B','C']);
  assert.deepEqual([...lowStockProducts([...east,...west])],['A','C']);
  assert.equal(lowStockProducts([]).size,0);
  assert.equal(lowStockProducts([row('E','9000000001')]).size,0);
});
