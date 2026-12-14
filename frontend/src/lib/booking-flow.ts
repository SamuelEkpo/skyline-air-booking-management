// Shared booking-flow state for the Phase 3 route split
// (/search -> /booking/passengers -> seats -> extras -> payment ->
// confirmation). Presentation-layer only: every API call made with
// this state is the same call the old single-page homepage made, with
// the same payload shape (see components/booking/Checkout.tsx).
//
// State lives in sessionStorage so back/refresh mid-checkout is safe.
// Flights are stored by id only and re-fetched (GET /api/flights/:id)
// on each step, so fares/seat inventory shown are never stale copies.
import {
  Booking,
  FareClass,
  Flight,
  PASSENGER_TYPE_MULTIPLIERS,
  PassengerType,
} from "./api";

export type SearchParams = {
  origin: string;
  destination: string;
  date: string;
  returnDate: string;
  tripType: "ONE_WAY" | "ROUND_TRIP";
  passengers: number;
};

export type Traveller = { firstName: string; lastName: string; type: PassengerType };

export type BookingFlowState = {
  search: SearchParams;
  outboundId: string | null;
  returnId: string | null;
  fareClass: FareClass;
  travellers: Traveller[];
  email: string;
  phone: string;
  seats: string[];
  bookings: Booking[] | null;
  paymentNote: string | null;
};

const KEY = "skyline.bookingFlow.v1";
// Same stash key the manage page uses before redirecting to the
// payment gateway, so its return-reconciliation works unchanged when
// checkout starts payment from /booking/payment.
export const PAY_RETURN_REF_KEY = "skyline.pendingPaymentRef";

export function loadFlow(): BookingFlowState | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as BookingFlowState) : null;
  } catch {
    return null;
  }
}

export function saveFlow(state: BookingFlowState) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable — steps still work within the tab session */
  }
}

export function clearFlow() {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

export function searchHref(s: SearchParams): string {
  const qs = new URLSearchParams({
    origin: s.origin,
    destination: s.destination,
    date: s.date,
    tripType: s.tripType,
    passengers: String(s.passengers),
  });
  if (s.tripType === "ROUND_TRIP") qs.set("returnDate", s.returnDate);
  return `/search?${qs}`;
}

// Display estimate from the server's published class fares and the
// fare-policy multipliers (mirrors the old homepage estimate); the
// server computes the authoritative total at booking time.
export function classPrice(flight: Flight | null, fareClass: FareClass): number {
  if (!flight) return 0;
  const info = flight.fareClasses?.find((c) => c.fareClass === fareClass);
  return info ? Number(info.price) : Number(flight.price);
}

export function estimateTotal(
  outbound: Flight | null,
  ret: Flight | null,
  fareClass: FareClass,
  travellers: Traveller[],
): number {
  const per = (f: Flight | null) =>
    travellers.reduce((s, t) => s + classPrice(f, fareClass) * PASSENGER_TYPE_MULTIPLIERS[t.type], 0);
  return per(outbound) + (ret ? per(ret) : 0);
}

// Checked-baggage allowance per cabin, mirroring the e-ticket policy
// in backend/src/tickets.ts (baggageFor). Infants: 1 x 10 kg checked,
// no carry-on.
export const CABIN_BAGGAGE: Record<FareClass, string> = {
  ECONOMY: "1 checked bag (23 kg) + 1 carry-on (7 kg)",
  PREMIUM_ECONOMY: "2 checked bags (23 kg each) + 1 carry-on (7 kg)",
  BUSINESS: "2 checked bags (32 kg each) + 1 carry-on (10 kg)",
  FIRST: "3 checked bags (32 kg each) + 1 carry-on (10 kg)",
};

export function baggageForTraveller(fareClass: FareClass, type: PassengerType): string {
  return type === "INFANT" ? "1 checked bag (10 kg)" : CABIN_BAGGAGE[fareClass];
}

export const RESTRICTED_BAGGAGE_NOTICE =
  "Restricted items (flammables, lithium batteries in checked baggage, sharp objects in cabin) must not be carried; see airport security notices. Excess baggage is charged at check-in.";
