import { DomainError } from './quantity.ts';

export type MovementKind = 'receipt' | 'transfer' | 'shipment' | 'count_adjustment';

export interface MovementPlan {
  kind: MovementKind;
  quantityMilli: number;
  sourceBalanceMilli: number;
  sourceReservedMilli: number;
  sourceLocationId: string | null;
  destinationLocationId: string | null;
  consumesReservation?: boolean;
  transfersReservation?: boolean;
}

export interface BalanceDelta {
  locationId: string;
  onHandDeltaMilli: number;
  reservedDeltaMilli: number;
}

export function planMovement(input: MovementPlan): BalanceDelta[] {
  const { kind, quantityMilli, sourceBalanceMilli, sourceReservedMilli, sourceLocationId, destinationLocationId } = input;
  if (!Number.isSafeInteger(quantityMilli) || quantityMilli <= 0) {
    throw new DomainError('INVALID_QUANTITY', 'Movement quantity must be a positive whole number of base units.');
  }

  const consumesReservation = input.consumesReservation === true;
  const transfersReservation = input.transfersReservation === true;
  if (transfersReservation && (kind !== 'transfer' || !consumesReservation)) {
    throw new DomainError('INVALID_RESERVATION_TRANSFER', 'A reserved transfer must consume the source reservation and preserve it at the destination.');
  }
  if (kind === 'receipt') {
    if (!destinationLocationId) throw new DomainError('DESTINATION_REQUIRED', 'Choose a destination location.');
    return [{ locationId: destinationLocationId, onHandDeltaMilli: quantityMilli, reservedDeltaMilli: 0 }];
  }

  if (kind === 'count_adjustment') {
    if (Boolean(sourceLocationId) === Boolean(destinationLocationId)) {
      throw new DomainError('INVALID_COUNT_ADJUSTMENT', 'A count adjustment must have exactly one source or destination location.');
    }
    if (destinationLocationId) {
      return [{ locationId: destinationLocationId, onHandDeltaMilli: quantityMilli, reservedDeltaMilli: 0 }];
    }
  }

  if (!sourceLocationId) throw new DomainError('SOURCE_REQUIRED', 'Choose a source location.');
  if (sourceBalanceMilli < quantityMilli) throw new DomainError('INSUFFICIENT_STOCK', 'There is not enough stock in the source location.', 409);
  if (consumesReservation) {
    if (sourceReservedMilli < quantityMilli) throw new DomainError('RESERVATION_MISMATCH', 'The order reservation is no longer available.', 409);
  } else if (sourceBalanceMilli - sourceReservedMilli < quantityMilli) {
    throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK', 'Some stock in this location is reserved by an order.', 409);
  }

  const sourceDelta = {
    locationId: sourceLocationId,
    onHandDeltaMilli: -quantityMilli,
    reservedDeltaMilli: consumesReservation ? -quantityMilli : 0,
  };

  if (kind === 'transfer') {
    if (!destinationLocationId) throw new DomainError('DESTINATION_REQUIRED', 'Choose a destination location.');
    if (destinationLocationId === sourceLocationId) throw new DomainError('SAME_LOCATION', 'Source and destination must differ.');
    return [sourceDelta, { locationId: destinationLocationId, onHandDeltaMilli: quantityMilli, reservedDeltaMilli: transfersReservation ? quantityMilli : 0 }];
  }

  if (kind === 'shipment' && destinationLocationId) {
    throw new DomainError('INVALID_DESTINATION', 'A customer shipment cannot target a warehouse location.');
  }
  return [sourceDelta];
}
