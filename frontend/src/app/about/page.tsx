"use client";

// Phase 4 — about page. Deliberately claim-free: it describes what
// the Skyline Air platform actually does and lists the live network
// from GET /api/airports. No founding dates, registration details,
// fleet sizes or performance figures are asserted.
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Airport,
  FALLBACK_AIRPORTS,
  FARE_CLASSES,
  fetchAirports,
} from "../../lib/api";
import { EXPERIENCE_IMAGES, HERO_IMAGE } from "../../lib/images";
import styles from "../pages.module.css";

export default function AboutPage() {
  const [airports, setAirports] = useState<Airport[]>(FALLBACK_AIRPORTS);

  useEffect(() => {
    fetchAirports().then(setAirports);
  }, []);

  const nigerian = airports.filter((a) => a.country === "Nigeria");
  const international = airports.filter((a) => a.country !== "Nigeria");

  return (
    <main className="container" id="main">
      <section className={styles.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
        <img className={styles.heroImg} src={HERO_IMAGE.src} alt={HERO_IMAGE.alt} width={1600} height={900} decoding="async" />
        <div className={styles.heroCopy}>
          <span className={styles.eyebrow}>Book · Manage · Operate · Grow</span>
          <h1 className="display">
            Smarter aviation management. <span>Higher possibilities.</span>
          </h1>
          <p>
            Skyline Air is an airline booking and management platform: passengers search, book, pay,
            check in and manage trips online, while operations teams run flights, fleet, crew and
            finance from the same system.
          </p>
        </div>
      </section>

      <section className={styles.section}>
        <span className="label">What Skyline Air does</span>
        <h2 className="display">One system, from search to boarding</h2>
        <div className={styles.prose}>
          <p>
            For passengers, Skyline Air covers the whole journey: live flight search with side-by-side
            cabin fares, seat selection from the real seat map, guest checkout, payment through a hosted
            provider checkout, e-tickets with PDF downloads, online check-in with QR boarding passes, and
            self-service changes and cancellations with a booking reference — no account required.
          </p>
          <p>
            Behind the scenes, the same platform runs the airline: flight scheduling and a live
            departures board, fleet and maintenance tracking, crew assignment, role-based staff access,
            payments and refunds, support tickets, notifications and operational reporting. What
            passengers see — fares, seats, flight status — comes from that operational data, not from a
            separate marketing copy of it.
          </p>
        </div>
        <div className={styles.factGrid}>
          <article className={styles.fact}>
            {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
            <img className={styles.factImg} src={EXPERIENCE_IMAGES.checkin.src} alt={EXPERIENCE_IMAGES.checkin.alt} loading="lazy" width={800} height={500} decoding="async" />
            <h3>Book &amp; manage</h3>
            <p>
              {FARE_CLASSES.length} cabin classes — {FARE_CLASSES.map((c) => c.label).join(", ")} — with
              published baggage allowances and fare rules shown before you pay.
            </p>
          </article>
          <article className={styles.fact}>
            {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
            <img className={styles.factImg} src={EXPERIENCE_IMAGES.boarding.src} alt={EXPERIENCE_IMAGES.boarding.alt} loading="lazy" width={800} height={500} decoding="async" />
            <h3>Check in &amp; board</h3>
            <p>
              Online check-in from 48 hours before departure, per-traveller boarding passes, and signed
              QR codes verified at the gate.
            </p>
          </article>
          <article className={styles.fact}>
            {/* eslint-disable-next-line @next/next/no-img-element -- SVG illustration asset */}
            <img className={styles.factImg} src={EXPERIENCE_IMAGES.baggage.src} alt={EXPERIENCE_IMAGES.baggage.alt} loading="lazy" width={800} height={500} decoding="async" />
            <h3>Operate &amp; grow</h3>
            <p>
              Fleet, crew, finance and reporting tools for the operations team, with every figure computed
              from live records.
            </p>
          </article>
        </div>
      </section>

      <section className={styles.section}>
        <span className="label">The network</span>
        <h2 className="display">{airports.length} destinations</h2>
        <div className={styles.prose}>
          <p>
            In Nigeria: {nigerian.map((a) => `${a.city} (${a.code})`).join(", ")}. Internationally:{" "}
            {international.map((a) => `${a.city} (${a.code})`).join(", ")}. This list is read live from
            the platform&apos;s airport directory — as routes are added, they appear here.
          </p>
        </div>
        <div className={styles.ctaRow}>
          <Link className="btn btn-primary btn-auto" href="/destinations">
            Explore destinations
          </Link>
          <Link className="btn btn-ghost btn-auto" href="/#book">
            Book a flight
          </Link>
          <Link className="btn btn-ghost btn-auto" href="/help">
            Help centre
          </Link>
        </div>
        <p className="muted-note">
          Fly smarter. Manage better. Site artwork is branded illustration, not operational photography.
        </p>
      </section>
    </main>
  );
}
