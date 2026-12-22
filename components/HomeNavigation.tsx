import styles from "./HomeNavigation.module.css";

export default function HomeNavigation() {
  return (
    <nav className={styles.navigation} aria-label="กลับหน้าหลัก">
      <a className={styles.home} href="/">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="m3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9" />
        </svg>
        หน้ารับสินค้า
      </a>
    </nav>
  );
}
