import Link from "next/link";
import { Logo } from "./Logo";
import styles from "./Footer.module.css";

// Footer links each go somewhere distinct and real: check-in starts
// from the booking widget's check-in tab, staff sign-in is discreet
// here (not in the public header). No support/about pages exist yet
// (Phase 4), so none are promised.
export default function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div>
          <Logo light />
          <p className={styles.blurb}>
            Smarter aviation management. Higher possibilities.
          </p>
          <p className={styles.pillars}>Book &middot; Manage &middot; Operate &middot; Grow</p>
        </div>
        <nav aria-label="Explore">
          <h4>Explore</h4>
          <Link href="/#book">Book a flight</Link>
          <Link href="/#destinations">Destinations</Link>
          <Link href="/#offers">Offers</Link>
          <Link href="/#board">Live flight status</Link>
        </nav>
        <nav aria-label="Your trip">
          <h4>Your trip</h4>
          <Link href="/manage">Manage booking</Link>
          <Link href="/#book">Check in</Link>
          <Link href="/account">My trips</Link>
        </nav>
        <nav aria-label="Company">
          <h4>Company</h4>
          <Link href="/#routes">Routes &amp; fares</Link>
          <Link href="/#cabins">Cabin classes</Link>
          <Link className={styles.staff} href="/admin">
            Staff sign-in
          </Link>
        </nav>
        <div className={styles.note}>
          <span>
            &copy; {new Date().getFullYear()} Skyline Air — Lagos &middot; Abuja &middot; Accra &middot;
            London &middot; Dubai &middot; New York
          </span>
          <span className={styles.tagline}>Fly smarter. Manage better.</span>
        </div>
      </div>
    </footer>
  );
}
