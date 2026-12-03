import { randomInt } from "crypto";

// Booking reference format (docs/database-design.md): SKY-XXXXXX,
// prefix "SKY-" + 6 uppercase alphanumeric characters.
const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export function generateBookingReference(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += CHARS[randomInt(CHARS.length)];
  }
  return `SKY-${suffix}`;
}
