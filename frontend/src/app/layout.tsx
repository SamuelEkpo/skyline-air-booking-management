import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Skyline Air — Flight Booking",
  description: "Search and book Skyline Air flights.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <div className="site-header-inner">
            <span className="brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M21.5 15.5v-2l-8.5-5V3.2a1.2 1.2 0 0 0-2.4 0V8.5l-8.5 5v2l8.5-2.6v5l-2.3 1.7v1.5l3.5-1 3.5 1v-1.5L13 18v-5.1l8.5 2.6z" />
              </svg>
            </span>
            <span>
              <span className="brand-name">Skyline Air</span>
              <span className="brand-tagline">Flight booking</span>
            </span>
            <span className="header-pill">Live booking</span>
          </div>
        </header>
        <main className="container">{children}</main>
        <footer className="site-footer">Skyline Air — search, book and fly.</footer>
      </body>
    </html>
  );
}
