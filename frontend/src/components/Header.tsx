import Link from "next/link";
import { Logo } from "./Logo";
import styles from "./Header.module.css";

// Public header: passenger routes only. The staff dashboard is
// deliberately absent here — it is linked discreetly from the footer.
export default function Header() {
  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <Link className={styles.brand} href="/" aria-label="Skyline Air — home">
          <Logo />
        </Link>
        <nav className={styles.nav} aria-label="Main">
          <Link href="/#book">Book a flight</Link>
          <Link href="/destinations">Destinations</Link>
          <Link href="/#offers">Offers</Link>
          <Link href="/manage">Manage booking</Link>
          <Link href="/help">Help</Link>
          <Link href="/account">My trips</Link>
          <Link className={styles.login} href="/account">
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
