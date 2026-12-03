import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Skyline Air — Flight Booking",
  description: "Search and book Skyline Air flights (MVP).",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <strong>Skyline Air</strong>
          <span>Flight booking — MVP</span>
        </header>
        <main className="container">{children}</main>
      </body>
    </html>
  );
}
