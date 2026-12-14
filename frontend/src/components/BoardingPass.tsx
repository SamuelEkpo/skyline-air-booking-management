"use client";

// Per-traveller boarding pass (extracted from /manage in Phase 4,
// same data fetching). The QR image is a real, scannable code
// rendered server-side from the pass's signed verification payload;
// gate staff verify the same payload when it is scanned.
import { useEffect, useState } from "react";
import { BoardingPass, Booking, fetchBoardingPass, formatDate, formatTime } from "../lib/api";
import styles from "./BoardingPass.module.css";

export default function BoardingPassCard({ booking, pass }: { booking: Booking; pass: BoardingPass }) {
  const [qrImage, setQrImage] = useState<string | null>(pass.qrImage ?? null);
  const passengerId = pass.passenger?.id;
  useEffect(() => {
    if (qrImage || !passengerId) return;
    let live = true;
    fetchBoardingPass(booking.reference, passengerId, booking.passenger.lastName)
      .then((full) => {
        if (live) setQrImage(full.qrImage ?? null);
      })
      .catch(() => {
        /* the ticket number below still identifies the pass */
      });
    return () => {
      live = false;
    };
  }, [booking.reference, passengerId, qrImage]);

  const f = pass.flight;
  return (
    <div className={styles.pass}>
      <div className={styles.main}>
        <div className={styles.head}>
          <strong className={styles.title}>BOARDING PASS</strong>
          <span className="badge badge-sky">{f.airline}</span>
        </div>
        <div className={styles.route}>
          <span className={styles.code}>{f.origin}</span>
          <span className={styles.arrow} aria-hidden="true">✈</span>
          <span className={styles.code}>{f.destination}</span>
        </div>
        <div className={styles.grid}>
          <div>
            <div className={styles.label}>Passenger</div>
            <div className={styles.value}>
              {pass.passenger
                ? `${pass.passenger.lastName.toUpperCase()}/${pass.passenger.firstName.toUpperCase()}`
                : "—"}
            </div>
          </div>
          <div>
            <div className={styles.label}>Flight</div>
            <div className={styles.value}>{f.flightNumber}</div>
          </div>
          <div>
            <div className={styles.label}>Date</div>
            <div className={styles.value}>{formatDate(f.departureAt)}</div>
          </div>
          <div>
            <div className={styles.label}>Boards</div>
            <div className={styles.value}>{formatTime(pass.boardingAt)}</div>
          </div>
          <div>
            <div className={styles.label}>Departs</div>
            <div className={styles.value}>{formatTime(f.departureAt)}</div>
          </div>
          <div>
            <div className={styles.label}>Ticket</div>
            <div className={styles.value}>{pass.ticketNumber ?? "—"}</div>
          </div>
        </div>
      </div>
      <div className={styles.stub}>
        <div>
          <div className={styles.label}>Seat</div>
          <div className={styles.seat}>{pass.seat ?? "Lap"}</div>
        </div>
        <div>
          <div className={styles.label}>Gate</div>
          <div className={styles.gate}>{pass.gate}</div>
        </div>
        {qrImage ? (
          // eslint-disable-next-line @next/next/no-img-element -- server-rendered QR data URL
          <img className={styles.qr} width={104} height={104} src={qrImage} alt="Boarding pass QR code — present at the gate" decoding="async" />
        ) : (
          <span className={styles.small}>QR loading…</span>
        )}
        <span className={styles.small}>
          {pass.boardedAt ? `Boarded ✓ ${formatTime(pass.boardedAt)}` : "Checked in ✓"}
        </span>
      </div>
    </div>
  );
}
