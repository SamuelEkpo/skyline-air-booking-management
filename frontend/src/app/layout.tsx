import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Skyline Air — Book Flights, Manage Trips",
  description:
    "Skyline Air: search and book flights across Nigeria and beyond, manage your booking, and fly with confidence.",
};

function PlaneMark() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"
        stroke="#fff"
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
              <Link href="/manage">Manage booking</Link>
              <Link href="/account">My trips</Link>
              <Link href="/admin">Dashboard</Link>
            </nav>
          </div>
        </header>
        {children}
        <footer className="site-footer">
          <div className="site-footer-inner">
            <span>© {new Date().getFullYear()} Skyline Air — Lagos · Abuja · Accra · London · Dubai · New York</span>
            <span>Demo build: sample schedules and fares; payments are a stub and no money is collected.</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
