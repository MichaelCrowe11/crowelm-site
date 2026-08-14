"use client";

import { useEffect, useState } from "react";

/**
 * Paper or graphite.
 *
 * The desktop app is paper-first with a dark variant, and this matches it. The
 * choice is stored and applied by an inline script before first paint (see
 * layout.tsx), so there is no flash of the wrong theme on load — this component
 * only reads what that script already decided.
 */
export function ThemeToggle() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);

  function toggle() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("crowelm-theme", next ? "dark" : "light");
    } catch {
      // Private browsing can refuse storage; the toggle still works for the
      // session, it just will not be remembered.
    }
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggle}
      aria-label={dark ? "Switch to paper theme" : "Switch to dark theme"}
      title={dark ? "Paper" : "Graphite"}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        {dark ? (
          <path
            fill="currentColor"
            d="M8 1a.6.6 0 0 1 .6.6v1.2a.6.6 0 1 1-1.2 0V1.6A.6.6 0 0 1 8 1Zm0 10.4a3.4 3.4 0 1 1 0-6.8 3.4 3.4 0 0 1 0 6.8Zm0-1.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Zm0 1.8a.6.6 0 0 1 .6.6v1.2a.6.6 0 1 1-1.2 0v-1.2a.6.6 0 0 1 .6-.6ZM1.6 7.4h1.2a.6.6 0 1 1 0 1.2H1.6a.6.6 0 1 1 0-1.2Zm11.6 0h1.2a.6.6 0 1 1 0 1.2h-1.2a.6.6 0 1 1 0-1.2ZM3.34 3.34a.6.6 0 0 1 .85 0l.85.85a.6.6 0 1 1-.85.85l-.85-.85a.6.6 0 0 1 0-.85Zm7.62 7.62a.6.6 0 0 1 .85 0l.85.85a.6.6 0 1 1-.85.85l-.85-.85a.6.6 0 0 1 0-.85Zm1.7-7.62a.6.6 0 0 1 0 .85l-.85.85a.6.6 0 0 1-.85-.85l.85-.85a.6.6 0 0 1 .85 0ZM5.04 10.96a.6.6 0 0 1 0 .85l-.85.85a.6.6 0 0 1-.85-.85l.85-.85a.6.6 0 0 1 .85 0Z"
          />
        ) : (
          <path
            fill="currentColor"
            d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a.6.6 0 0 0-.83-.68 6.8 6.8 0 1 0 8.6 8.6.6.6 0 0 0-.67-.82Zm-5.6 3.9a5.6 5.6 0 0 1-2.6-10.55A6.8 6.8 0 0 0 13.05 11a5.57 5.57 0 0 1-5.15 2.5Z"
          />
        )}
      </svg>
    </button>
  );
}
