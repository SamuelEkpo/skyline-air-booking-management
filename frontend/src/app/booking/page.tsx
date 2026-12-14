"use client";

// /booking itself has no step of its own: resume at passengers when a
// flight is selected, otherwise send the visitor to search.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { loadFlow } from "../../lib/booking-flow";

export default function BookingIndexPage() {
  const router = useRouter();
  useEffect(() => {
    const flow = loadFlow();
    router.replace(flow?.bookings ? "/booking/confirmation" : flow?.outboundId ? "/booking/passengers" : "/#book");
  }, [router]);
  return (
    <main className="container" id="main">
      <div className="skeleton-stack" aria-label="Loading booking">
        <div className="skeleton" />
      </div>
    </main>
  );
}
