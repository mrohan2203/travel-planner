/** A problem the traveller can act on. `field` names the form field to highlight. */
export class PlanError extends Error {
  constructor(
    readonly code: 'INVALID_DATE' | 'SAME_PLACE' | 'NO_ROUTE' | 'RETURN_TOO_EARLY' | 'TOO_EARLY',
    message: string,
    readonly field?: 'origin' | 'destination' | 'departDate' | 'returnDate',
  ) {
    super(message);
    this.name = 'PlanError';
  }
}
