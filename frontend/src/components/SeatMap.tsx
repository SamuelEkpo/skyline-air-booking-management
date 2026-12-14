"use client";

// Visual seat map for one cabin zone of a flight's seat map
// (extracted from the homepage SeatPicker in Phase 3, same data and
// toggle contract). Seats are optional at booking: anything not
// picked here is assigned at check-in. Taken seats are disabled;
// only the booked class's zone is shown (the server validates the
// zone again on submit).
import { FareClass, SeatMap, SeatMapEntry, fareClassLabel } from "../lib/api";
import styles from "./SeatMap.module.css";

export default function SeatMapPicker({
  map,
  fareClass,
  selected,
  max,
  onToggle,
}: {
  map: SeatMap;
  fareClass: FareClass;
  selected: string[];
  max: number;
  onToggle: (seat: string) => void;
}) {
  const zone = map.seats.filter((s) => s.fareClass === fareClass);
  const rows = new Map<number, SeatMapEntry[]>();
  for (const s of zone) {
    const row = parseInt(s.seat, 10);
    rows.set(row, [...(rows.get(row) ?? []), s]);
  }
  const letters = [...new Set(zone.map((s) => s.seat.slice(-1)))].sort();
  const aisleAfter = Math.floor(letters.length / 2) - 1;

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <strong>
          Choose seats — {fareClassLabel(fareClass)} cabin · {selected.length}/{max} picked
        </strong>
        <span>Optional: skip and seats are assigned at check-in.</span>
      </div>
      <div className={styles.fuselage} role="group" aria-label={`${fareClassLabel(fareClass)} seat map`}>
        <div className={styles.nose} aria-hidden="true">
          <span>✈ {map.flightNumber}</span>
        </div>
        <div className={`${styles.row} ${styles.letters}`} aria-hidden="true">
          <span className={styles.rowNum} />
          {letters.map((l, i) => (
            <span key={l} className={styles.letterWrap}>
              <span className={styles.letter}>{l}</span>
              {i === aisleAfter && <span className={styles.aisle} />}
            </span>
          ))}
        </div>
        {[...rows.entries()].map(([row, seats]) => (
          <div className={styles.row} key={row}>
            <span className={styles.rowNum}>{row}</span>
            {seats.map((s, i) => {
              const isSelected = selected.includes(s.seat);
              return (
                <span key={s.seat} className={styles.seatWrap}>
                  <button
                    type="button"
                    className={`${styles.seat}${isSelected ? ` ${styles.selected}` : ""}${s.status === "TAKEN" ? ` ${styles.taken}` : ""}`}
                    disabled={s.status === "TAKEN"}
                    onClick={() => onToggle(s.seat)}
                    title={s.status === "TAKEN" ? `Seat ${s.seat} (taken)` : `Seat ${s.seat}`}
                    aria-label={`Seat ${s.seat}${s.status === "TAKEN" ? " (taken)" : isSelected ? " (selected)" : ""}`}
                    aria-pressed={isSelected}
                  >
                    {s.seat.slice(-1)}
                  </button>
                  {i === aisleAfter && <span className={styles.aisle} aria-hidden="true" />}
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <div className={styles.legend}>
        <span>
          <span className={styles.swatch} /> Available
        </span>
        <span>
          <span className={`${styles.swatch} ${styles.selected}`} /> Your pick
        </span>
        <span>
          <span className={`${styles.swatch} ${styles.taken}`} /> Taken
        </span>
        {selected.length > 0 && <span className={styles.picked}>Picked: {selected.join(", ")}</span>}
      </div>
    </div>
  );
}
