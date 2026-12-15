import type { Metadata, Viewport } from "next";
import Header from "../components/Header";
import Footer from "../components/Footer";
import "./globals.css";

export const viewport: Viewport = { themeColor: "#062c4f" };

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://skyline-air-frontend.onrender.com"),
  title: "Skyline Air — Book Flights, Manage Trips",
  description:
    "Skyline Air: search and book flights across Nigeria and beyond, manage your booking, and fly with confidence. Fly smarter. Manage better.",
  icons: { icon: "/images/favicon.svg", shortcut: "/images/favicon.svg" },
  openGraph: {
    title: "Skyline Air — Fly smarter. Manage better.",
    description:
      "Smarter aviation management. Higher possibilities. Book, manage, operate and grow with Skyline Air.",
    type: "website",
    images: [{ url: "/images/og-image.svg", width: 1200, height: 630, alt: "Skyline Air" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Skyline Air — Fly smarter. Manage better.",
    description: "Book and manage flights across Nigeria and beyond with Skyline Air.",
    images: ["/images/og-image.svg"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB">
      <head>
        <link rel="preconnect" href="https://skyline-air-backend.onrender.com" />
        <link rel="dns-prefetch" href="https://skyline-air-backend.onrender.com" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Sora:ital,wght@0,600;0,700;0,800;1,700;1,800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <Header />
        {children}
        <Footer />
      </body>
    </html>
  );
}
