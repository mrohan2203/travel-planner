/** A problem the traveller can act on. `field` names the form field to highlight. */
export class PlanError extends Error {
  constructor(
    readonly code: 'INVALID_DATE' | 'SAME_PLACE' | 'NO_ROUTE' | 'RETURN_TOO_EARLY' | 'TOO_EARLY' | 'FLIGHT_GONE' | 'FLIGHTS_CLASH',
    message: string,
    readonly field?: 'origin' | 'destination' | 'departDate' | 'returnDate' | `more.${number}`,
  ) {
    super(message);
    this.name = 'PlanError';
  }
}
