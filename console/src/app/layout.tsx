import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CroweLM",
  description:
    "Lane-first access to frontier models, with spend and data-handling policy visible on every turn.",
  icons: { icon: "/brand/crowe-logic-mark.svg" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6f8" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0b" },
  ],
};

/**
 * Applied before first paint, so the page never renders in one theme and then
 * snaps to the other. It reads a stored choice and falls back to the OS
 * preference; anything it throws is ignored, because a failed theme lookup must
 * not stop the document rendering.
 */
const THEME_SCRIPT = `
try {
  var stored = localStorage.getItem('crowelm-theme');
  var dark = stored ? stored === 'dark'
    : window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (dark) document.documentElement.classList.add('dark');
} catch (e) {}
`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
