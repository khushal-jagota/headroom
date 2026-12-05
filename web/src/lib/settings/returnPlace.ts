/** Where "Back to Panels" goes: the last address outside Settings in this tab. */
let placeOutsideSettings = "#/workspace";
/** Where ⌘I goes back to from Review: the last address outside Review and Settings. */
let placeOutsideReview = "#/workspace";

const SETTINGS = /^#\/settings(?:[/?]|$)/;
const REVIEW = /^#\/review(?:[/?]|$)/;

export function rememberPlace(hash: string): void {
  if (SETTINGS.test(hash)) return;
  placeOutsideSettings = hash;
  if (!REVIEW.test(hash)) placeOutsideReview = hash;
}

export function returnPlace(): string {
  return placeOutsideSettings;
}

export function reviewReturnPlace(): string {
  return placeOutsideReview;
}
