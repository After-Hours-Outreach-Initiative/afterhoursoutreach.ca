export interface VestStock {
  /** Vests directors can lend out on a patrol. */
  spare: number;
  /** Vests on hand to buy. At zero, volunteers can ask for a bulk order. */
  forSale: number;
}
/** Used until a director saves the counts. */
export const defaultVestStock: VestStock = { spare: 4, forSale: 3 };
export const maxVests = 99;
export const vestPrice = 130;

/** How a patrol's vests add up. Anyone not marked as having their own counts
 * as being without one. */
export function vestSummary(without: number, spare: number) {
  if (!without) return "Everyone has a vest";
  return [
    `${without} without a vest`,
    `${spare} spare`,
    ...(without > spare ? [`${without - spare} short`] : []),
  ].join(" · ");
}

const interestDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  month: "short",
  day: "numeric",
  year: "numeric",
});
export const formatVestInterest = (instant: number) =>
  interestDate.format(instant);
