export function inventoryChecks(db) {
  const checks = [
    {
      id: 'ledger_to_stock_balances',
      description: 'Movement ledger on-hand equals aggregate stock balances',
      sql: `WITH ledger AS (
          SELECT tenant_id, product_id, source_location_id AS location_id, -quantity_milli AS delta
            FROM inventory_movements WHERE source_location_id IS NOT NULL
          UNION ALL
          SELECT tenant_id, product_id, destination_location_id AS location_id, quantity_milli AS delta
            FROM inventory_movements WHERE destination_location_id IS NOT NULL
        ), totals AS (
          SELECT tenant_id, product_id, location_id, SUM(delta) AS on_hand_milli
            FROM ledger GROUP BY tenant_id, product_id, location_id
        ), keys AS (
          SELECT tenant_id, product_id, location_id FROM stock_balances
          UNION SELECT tenant_id, product_id, location_id FROM totals
        )
        SELECT p.sku, locations.code AS location,
            COALESCE(totals.on_hand_milli, 0) AS ledger_milli,
            COALESCE(stock_balances.on_hand_milli, 0) AS projection_milli
          FROM keys
          JOIN products p ON p.tenant_id = keys.tenant_id AND p.id = keys.product_id
          JOIN locations ON locations.tenant_id = keys.tenant_id AND locations.id = keys.location_id
          LEFT JOIN totals ON totals.tenant_id = keys.tenant_id AND totals.product_id = keys.product_id AND totals.location_id = keys.location_id
          LEFT JOIN stock_balances ON stock_balances.tenant_id = keys.tenant_id AND stock_balances.product_id = keys.product_id AND stock_balances.location_id = keys.location_id
          WHERE COALESCE(totals.on_hand_milli, 0) <> COALESCE(stock_balances.on_hand_milli, 0)
          ORDER BY p.sku, locations.code`,
    },
    {
      id: 'ledger_to_lot_balances',
      description: 'Movement ledger on-hand equals lot balances',
      sql: `WITH ledger AS (
          SELECT tenant_id, product_id, lot_id, source_location_id AS location_id, -quantity_milli AS delta
            FROM inventory_movements WHERE source_location_id IS NOT NULL AND lot_id IS NOT NULL
          UNION ALL
          SELECT tenant_id, product_id, lot_id, destination_location_id AS location_id, quantity_milli AS delta
            FROM inventory_movements WHERE destination_location_id IS NOT NULL AND lot_id IS NOT NULL
        ), totals AS (
          SELECT tenant_id, product_id, lot_id, location_id, SUM(delta) AS on_hand_milli
            FROM ledger GROUP BY tenant_id, product_id, lot_id, location_id
        ), keys AS (
          SELECT tenant_id, product_id, lot_id, location_id FROM lot_balances
          UNION SELECT tenant_id, product_id, lot_id, location_id FROM totals
        )
        SELECT p.sku, lots.lot_code, locations.code AS location,
            COALESCE(totals.on_hand_milli, 0) AS ledger_milli,
            COALESCE(lot_balances.on_hand_milli, 0) AS projection_milli
          FROM keys
          JOIN products p ON p.tenant_id = keys.tenant_id AND p.id = keys.product_id
          JOIN lots ON lots.tenant_id = keys.tenant_id AND lots.id = keys.lot_id
          JOIN locations ON locations.tenant_id = keys.tenant_id AND locations.id = keys.location_id
          LEFT JOIN totals ON totals.tenant_id = keys.tenant_id AND totals.product_id = keys.product_id AND totals.lot_id = keys.lot_id AND totals.location_id = keys.location_id
          LEFT JOIN lot_balances ON lot_balances.tenant_id = keys.tenant_id AND lot_balances.product_id = keys.product_id AND lot_balances.lot_id = keys.lot_id AND lot_balances.location_id = keys.location_id
          WHERE COALESCE(totals.on_hand_milli, 0) <> COALESCE(lot_balances.on_hand_milli, 0)
          ORDER BY p.sku, lots.lot_code, locations.code`,
    },
    {
      id: 'aggregate_to_lot_balances',
      description: 'Aggregate balances equal the sum of lot balances',
      sql: `WITH lot_totals AS (
          SELECT tenant_id, product_id, location_id, SUM(on_hand_milli) AS on_hand_milli,
              SUM(reserved_milli) AS reserved_milli
            FROM lot_balances GROUP BY tenant_id, product_id, location_id
        ), keys AS (
          SELECT tenant_id, product_id, location_id FROM stock_balances
          UNION SELECT tenant_id, product_id, location_id FROM lot_totals
        )
        SELECT p.sku, locations.code AS location,
            COALESCE(lot_totals.on_hand_milli, 0) AS lots_on_hand_milli,
            COALESCE(stock_balances.on_hand_milli, 0) AS aggregate_on_hand_milli,
            COALESCE(lot_totals.reserved_milli, 0) AS lots_reserved_milli,
            COALESCE(stock_balances.reserved_milli, 0) AS aggregate_reserved_milli
          FROM keys
          JOIN products p ON p.tenant_id = keys.tenant_id AND p.id = keys.product_id
          JOIN locations ON locations.tenant_id = keys.tenant_id AND locations.id = keys.location_id
          LEFT JOIN lot_totals ON lot_totals.tenant_id = keys.tenant_id AND lot_totals.product_id = keys.product_id AND lot_totals.location_id = keys.location_id
          LEFT JOIN stock_balances ON stock_balances.tenant_id = keys.tenant_id AND stock_balances.product_id = keys.product_id AND stock_balances.location_id = keys.location_id
          WHERE COALESCE(lot_totals.on_hand_milli, 0) <> COALESCE(stock_balances.on_hand_milli, 0)
            OR COALESCE(lot_totals.reserved_milli, 0) <> COALESCE(stock_balances.reserved_milli, 0)
          ORDER BY p.sku, locations.code`,
    },
    {
      id: 'reservations_to_stock_balances',
      description: 'Active reservations equal aggregate reserved balances',
      sql: `WITH reserved AS (
          SELECT r.tenant_id, r.product_id, r.location_id,
              SUM(r.quantity_milli - COALESCE((SELECT SUM(pc.shipped_milli) FROM pick_confirmations pc
                WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0)) AS reserved_milli
            FROM reservations r WHERE r.status = 'active'
            GROUP BY r.tenant_id, r.product_id, r.location_id
        ), keys AS (
          SELECT tenant_id, product_id, location_id FROM stock_balances
          UNION SELECT tenant_id, product_id, location_id FROM reserved
        )
        SELECT p.sku, locations.code AS location,
            COALESCE(reserved.reserved_milli, 0) AS reservations_milli,
            COALESCE(stock_balances.reserved_milli, 0) AS projection_milli
          FROM keys
          JOIN products p ON p.tenant_id = keys.tenant_id AND p.id = keys.product_id
          JOIN locations ON locations.tenant_id = keys.tenant_id AND locations.id = keys.location_id
          LEFT JOIN reserved ON reserved.tenant_id = keys.tenant_id AND reserved.product_id = keys.product_id AND reserved.location_id = keys.location_id
          LEFT JOIN stock_balances ON stock_balances.tenant_id = keys.tenant_id AND stock_balances.product_id = keys.product_id AND stock_balances.location_id = keys.location_id
          WHERE COALESCE(reserved.reserved_milli, 0) <> COALESCE(stock_balances.reserved_milli, 0)
          ORDER BY p.sku, locations.code`,
    },
    {
      id: 'reservations_to_lot_balances',
      description: 'Active lot reservations equal lot reserved balances',
      sql: `WITH reserved AS (
          SELECT r.tenant_id, r.product_id, r.lot_id, r.location_id,
              SUM(r.quantity_milli - COALESCE((SELECT SUM(pc.shipped_milli) FROM pick_confirmations pc
                WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0)) AS reserved_milli
            FROM reservations r WHERE r.status = 'active'
            GROUP BY r.tenant_id, r.product_id, r.lot_id, r.location_id
        ), keys AS (
          SELECT tenant_id, product_id, lot_id, location_id FROM lot_balances
          UNION SELECT tenant_id, product_id, lot_id, location_id FROM reserved
        )
        SELECT p.sku, lots.lot_code, locations.code AS location,
            COALESCE(reserved.reserved_milli, 0) AS reservations_milli,
            COALESCE(lot_balances.reserved_milli, 0) AS projection_milli
          FROM keys
          JOIN products p ON p.tenant_id = keys.tenant_id AND p.id = keys.product_id
          JOIN lots ON lots.tenant_id = keys.tenant_id AND lots.id = keys.lot_id
          JOIN locations ON locations.tenant_id = keys.tenant_id AND locations.id = keys.location_id
          LEFT JOIN reserved ON reserved.tenant_id = keys.tenant_id AND reserved.product_id = keys.product_id AND reserved.lot_id = keys.lot_id AND reserved.location_id = keys.location_id
          LEFT JOIN lot_balances ON lot_balances.tenant_id = keys.tenant_id AND lot_balances.product_id = keys.product_id AND lot_balances.lot_id = keys.lot_id AND lot_balances.location_id = keys.location_id
          WHERE COALESCE(reserved.reserved_milli, 0) <> COALESCE(lot_balances.reserved_milli, 0)
          ORDER BY p.sku, lots.lot_code, locations.code`,
    },
  ];

  return checks.map((check) => ({
    id: check.id,
    description: check.description,
    mismatches: db.prepare(check.sql).all(),
  }));
}
