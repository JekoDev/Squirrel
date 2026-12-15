/** Preserve display spelling. Compare complete names consistently across both databases and the UI. */
export function productNameKey(name:string) {
  return name.normalize('NFKC').trim().replace(/\s+/gu,' ').toUpperCase();
}

export type ProductNamePolicy = {allowDuplicates:boolean;revision:string};
