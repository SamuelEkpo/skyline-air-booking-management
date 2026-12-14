"use client";

// Phase 4 — help centre. Every answer below is taken from the actual
// policies implemented in the backend (tickets.ts check-in window and
// baggage, reservations fare rules, app.ts change/cancel/refund and
// payment verification) — nothing here promises a service the system
// does not provide.
import { useMemo, useState } from "react";
import Link from "next/link";
import styles from "../pages.module.css";

type Faq = { q: string; a: React.ReactNode; keywords: string };
type Group = { title: string; faqs: Faq[] };

const GROUPS: Group[] = [
  {
    title: "Booking & fares",
    faqs: [
      {
        q: "Do I need an account to book?",
        keywords: "guest account register sign up",
        a: (
          <p>
            No — checkout is guest-first. An account simply links your bookings together so you can see
            every trip in one place; if you later register with the same email you booked with, those
            bookings appear in your account automatically.
          </p>
        ),
      },
      {
        q: "How are child and infant fares calculated?",
        keywords: "child infant baby fare price discount lap",
        a: (
          <p>
            Children (2–11) pay 75% of the cabin fare. Infants (under 2) pay 10% and travel on an
            adult&apos;s lap with no seat of their own — one infant per adult. The server applies these
            rules and your confirmation shows the exact total per traveller.
          </p>
        ),
      },
      {
        q: "Can I choose my seat when I book?",
        keywords: "seat selection pick choose map",
        a: (
          <p>
            Yes — during checkout you can pick seats from the live seat map for your cabin on the outbound
            flight. Seat selection is optional: anything you don&apos;t pick (and return-leg seats) is
            assigned at check-in, in your booked cabin class.
          </p>
        ),
      },
      {
        q: "It says I may already have a booking — what does that mean?",
        keywords: "duplicate already booked warning",
        a: (
          <p>
            If the same travellers are already booked on the same flight, we warn you before creating a
            second booking and show the existing reference. If the second booking is intentional, choose
            “Book anyway” and it will be created.
          </p>
        ),
      },
    ],
  },
  {
    title: "Payment & e-tickets",
    faqs: [
      {
        q: "How do I pay, and is my card safe?",
        keywords: "pay card flutterwave paystack checkout secure",
        a: (
          <p>
            Payment is taken on our payment provider&apos;s hosted checkout page — your card details never
            touch this site. A booking is only marked paid when the provider confirms the payment to us;
            returning from the payment page alone doesn&apos;t mark it paid, and you can re-check the
            status any time from <Link href="/manage">Manage booking</Link>.
          </p>
        ),
      },
      {
        q: "When is my e-ticket valid for travel?",
        keywords: "eticket e-ticket valid travel issued pdf",
        a: (
          <p>
            An e-ticket is valid for travel once the booking is confirmed <em>and</em> payment is
            confirmed. Until then the ticket shows why it isn&apos;t valid yet. You can download each
            ticket as a PDF, or all tickets for a booking together, from Manage booking — and resend them
            by email/WhatsApp where those channels are configured.
          </p>
        ),
      },
      {
        q: "I paid but my booking doesn't show as paid. What now?",
        keywords: "paid not showing pending verify payment status",
        a: (
          <p>
            Open <Link href="/manage">Manage booking</Link> with your reference and use “I have paid —
            check status”. We verify directly with the provider; if they confirm, your tickets become
            valid for travel straight away.
          </p>
        ),
      },
    ],
  },
  {
    title: "Check-in & boarding",
    faqs: [
      {
        q: "When does online check-in open and close?",
        keywords: "check in online opens closes hours boarding pass",
        a: (
          <p>
            Online check-in opens 48 hours before departure and closes 60 minutes before the flight. Each
            traveller checks in individually and gets their own boarding pass with seat, gate, boarding
            time and a QR code to present at the gate. Seats picked at booking are kept.
          </p>
        ),
      },
      {
        q: "I missed online check-in. Can I still fly?",
        keywords: "missed closed airport check in late",
        a: <p>Yes — once online check-in closes (60 minutes before departure), please check in at the airport.</p>,
      },
    ],
  },
  {
    title: "Baggage",
    faqs: [
      {
        q: "What baggage is included in my fare?",
        keywords: "baggage allowance checked carry-on kg weight bags",
        a: (
          <ul>
            <li>Economy: 1 checked bag (23 kg) + 1 carry-on (7 kg)</li>
            <li>Premium Economy: 2 checked bags (23 kg each) + 1 carry-on (7 kg)</li>
            <li>Business: 2 checked bags (32 kg each) + 1 carry-on (10 kg)</li>
            <li>First: 3 checked bags (32 kg each) + 1 carry-on (10 kg)</li>
            <li>Infants: 1 checked bag (10 kg)</li>
          </ul>
        ),
      },
      {
        q: "Can I buy extra baggage online?",
        keywords: "extra excess additional bags buy",
        a: (
          <p>
            Paid extras aren&apos;t sold online yet. Excess baggage is charged at check-in. Restricted
            items — flammables, lithium batteries in checked baggage, sharp objects in the cabin — must
            not be carried; see airport security notices.
          </p>
        ),
      },
    ],
  },
  {
    title: "Changes, cancellations & refunds",
    faqs: [
      {
        q: "How do I change my flight or cabin class?",
        keywords: "change modify reschedule date class",
        a: (
          <p>
            Retrieve your booking in <Link href="/manage">Manage booking</Link> and choose “Change flight
            or class”. Your travellers stay the same; seat picks don&apos;t transfer, so you re-pick from
            the new flight&apos;s seat map or leave seats to check-in. Any fare difference is shown before
            you confirm: an unpaid booking simply follows the new total, and a paid booking is never
            silently re-charged — differences settle through the payment/refund workflow.
          </p>
        ),
      },
      {
        q: "How do cancellations and refunds work?",
        keywords: "cancel refund money back",
        a: (
          <p>
            Cancel from Manage booking — seats are released back for sale immediately, and cancelling a
            checked-in booking also cancels the check-in. Cancellations before departure raise a refund
            request for any collected payment, processed back through the original payment provider after
            finance approval. Unpaid bookings are cancelled with no charge.
          </p>
        ),
      },
      {
        q: "I've lost my booking reference. How do I find my trip?",
        keywords: "lost reference retrieve find booking surname",
        a: (
          <p>
            Your reference (it looks like SKY-7K2QX9) is on your confirmation and e-ticket. With it and the
            lead passenger&apos;s surname you can retrieve the booking in{" "}
            <Link href="/manage">Manage booking</Link>. If you booked while signed in — or register with
            the same email — the trip also appears under <Link href="/account">My trips</Link>.
          </p>
        ),
      },
    ],
  },
  {
    title: "Support",
    faqs: [
      {
        q: "How do I contact support?",
        keywords: "contact support help ticket complaint lost baggage",
        a: (
          <p>
            Signed-in passengers can open a support ticket from <Link href="/account">My trips</Link>{" "}
            (enquiries, complaints, feedback, lost baggage, refund requests and booking assistance) and
            replies land in the same thread, with notifications in your account inbox. For anything about
            a specific trip, include your booking reference.
          </p>
        ),
      },
    ],
  },
];

export default function HelpPage() {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const groups = useMemo(
    () =>
      GROUPS.map((g) => ({
        ...g,
        faqs: g.faqs.filter(
          (f) => !q || f.q.toLowerCase().includes(q) || f.keywords.includes(q),
        ),
      })).filter((g) => g.faqs.length > 0),
    [q],
  );

  return (
    <main className="container" id="main">
      <h1 className="page-title">Help centre</h1>
      <p className="page-sub">
        Answers from Skyline Air&apos;s actual booking, baggage, check-in and refund policies.
      </p>
      <div className={styles.searchBox}>
        <input
          type="search"
          className={styles.searchInput}
          placeholder="Search help — e.g. baggage, check-in, refund…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search help articles"
        />
      </div>

      {groups.length === 0 && (
        <div className="empty-state">
          Nothing matches “{query}”. Try a shorter word, or open a support ticket from{" "}
          <Link href="/account">My trips</Link>.
        </div>
      )}

      {groups.map((g) => (
        <section key={g.title} className={styles.faqGroup}>
          <h2>{g.title}</h2>
          {g.faqs.map((f) => (
            <details key={f.q} className={styles.faq} open={Boolean(q)}>
              <summary>{f.q}</summary>
              <div className={styles.faqBody}>{f.a}</div>
            </details>
          ))}
        </section>
      ))}

      <section className={styles.section}>
        <div className="trust-strip">
          <span>
            <span className="tick">✓</span>
            <Link href="/manage">Manage your booking</Link>
          </span>
          <span>
            <span className="tick">✓</span>
            <Link href="/account">My trips &amp; support tickets</Link>
          </span>
          <span>
            <span className="tick">✓</span>
            <Link href="/destinations">Where we fly</Link>
          </span>
        </div>
      </section>
    </main>
  );
}
