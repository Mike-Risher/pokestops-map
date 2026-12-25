// A completed current visit supersedes historical evidence, even when no row arrived.
export function createInference({ covered, cellsWithResponseEvidence, previous }) {
  function hasResponseEvidence(token) {
    if (covered.has(token)) {
      return cellsWithResponseEvidence.has(token);
    }
    return previous.get(token)?.matched === true;
  }

  // One incidentally captured stop is insufficient. Require evidence from a completed
  // visit before displaying a yellow marker.
  function canInfer(token, stopCount) {
    if (stopCount !== 1) return false;
    return hasResponseEvidence(token);
  }

  return { hasResponseEvidence, canInfer };
}
