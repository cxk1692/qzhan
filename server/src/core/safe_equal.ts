// Comparing a signature or token someone sent us with the one we expect.
// `===` stops at the first different character, so how long it takes says how much of a guess was right.
// Both sides are hashed first (same length either way), then compared with timingSafeEqual: the time is the same
// whatever was sent, and not even the length of the expected value shows.
import { createHash, timingSafeEqual } from "node:crypto";

export function safeEqual(a: string, b: string): boolean {
  const x = createHash("sha256").update(a, "utf8").digest();
  const y = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(x, y);
}
