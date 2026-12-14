import { DomainError } from '@squirrel/domain';
import { handlingFor, markerFlags, type MarkerUpdate } from '../../../packages/domain/src/handling.ts';

export function changeHandling(current:Record<string,unknown>|undefined, input:MarkerUpdate) {
  if (!current) throw new DomainError('HANDLING_TARGET_NOT_FOUND','Product or lot was not found.',404);
  const before=handlingFor(current);
  const flags=markerFlags(input.markers);
  if (before.markerVersion!==input.markerVersion) {
    throw new DomainError('CATALOG_VERSION_CONFLICT','Markers changed. Reload before saving.',409);
  }
  const changed=flags!==Number(current.handling_flags);
  const after=handlingFor({handling_flags:flags,handling_version:before.markerVersion+Number(changed)});
  return {before,after,flags,changed};
}
