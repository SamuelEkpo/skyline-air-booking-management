import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Skyline Air — Book Flights, Manage Trips",
  description:
    "Skyline Air: search and book flights across Nigeria and beyond, manage your booking, and fly with confidence.",
};

function PlaneMark({ size = 19, color = "#fff" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Archivo:wght@700;800;900&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <header className="site-header">
          <div className="site-header-inner">
            <Link className="brand" href="/">
              <span className="brand-mark">
                <PlaneMark />
              </span>
              <span>
                Skyline Air
                <small>Fly beyond</small>
              </span>
            </Link>
            <nav className="main-nav">
              <Link href="/">Book a flight</Link>
              <Link href="/#destinations">Destinations</Link>
              <Link href="/#offers">Offers</Link>
              <Link href="/manage">Manage booking</Link>
              <Link href="/account">My trips</Link>
              <Link href="/admin">Dashboard</Link>
              <Link className="login-pill" href="/account">
                LOGIN
              </Link>
            </nav>
          </div>
        </header>
        {children}
        <footer className="site-footer">
          <div className="site-footer-inner">
            <div>
              <div className="footer-brand">Skyline Air</div>
              <p style={{ margin: "0.5rem 0 0", maxWidth: "42ch", lineHeight: 1.55 }}>
                Nigeria&apos;s wings, the world&apos;s sky — flying from Lagos, Abuja and Port Harcourt to
                the world.
              </p>
            </div>
            <div>
              <h4>Explore</h4>
              <Link href="/">Book a flight</Link>
              <Link href="/#destinations">Destinations</Link>
              <Link href="/#offers">Offers</Link>
              <Link href="/#board">Live flight status</Link>
            </div>
            <div>
              <h4>Your trip</h4>
              <Link href="/manage">Manage booking</Link>
              <Link href="/manage">Check in</Link>
              <Link href="/account">My trips</Link>
              <Link href="/account">Support</Link>
            </div>
            <div>
              <h4>Company</h4>
              <Link href="/admin">Operations dashboard</Link>
              <Link href="/#routes">Routes &amp; fares</Link>
              <Link href="/account">Create an account</Link>
            </div>
            <div className="footer-note">
              <span>© {new Date().getFullYear()} Skyline Air — Lagos · Abuja · Accra · London · Dubai · New York</span>
              <span>Demo build: sample schedules and fares; payments are a stub and no money is collected.</span>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
