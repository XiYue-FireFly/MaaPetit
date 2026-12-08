
/** The auto-report bridge can erase its disk copy after ack. Verify the exact stored bytes first. */
export function writeVerifiedAggregatorStorage(key: string, value: unknown, previous: string | null): () => void {
  const expected = JSON.stringify(value);
  const verify = () => {
    if (localStorage.getItem(key) !== expected) throw new Error('Aggregator storage readback failed');
  };
  if (previous !== expected) localStorage.setItem(key, expected);
  verify();
  return verify;
}
