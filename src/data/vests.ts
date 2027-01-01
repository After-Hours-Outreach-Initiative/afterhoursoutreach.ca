export interface VestStock {
  /** Vests directors can lend out on a patrol. */
  spare: number;
  /** Vests on hand to buy. At zero, volunteers can ask for a bulk order. */
  forSale: number;
}
/** Used until a director saves the counts. */
export const defaultVestStock: VestStock = { spare: 5, forSale: 3 };
export const maxVests = 99;
export const vestPrice = 130;

const count = (total: number, one: string) =>
  `${total} ${total === 1 ? one : `${one}s`}`;

/** What a director or team lead should bring. Anyone not marked as having their
 * own vest counts as needing one. */
export function vestsToBring(
  needed: number,
  newVolunteers: number,
  spare: number,
) {
  if (!needed) return "No spare vests needed";
  return [
    `Bring ${count(needed, "vest")}`,
    ...(newVolunteers ? [count(newVolunteers, "new volunteer")] : []),
    ...(needed > spare ? [`Only ${spare} available`] : []),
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
