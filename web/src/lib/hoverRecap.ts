/** An accepted ask can clear the old recap before a replacement arrives. */
export function recapRequestComplete(recap: string, requestedText: string, sawEmpty: boolean): boolean {
  return recap !== "" && (sawEmpty || recap !== requestedText);
}
