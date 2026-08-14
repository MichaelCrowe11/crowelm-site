import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CroweLM Console",
  description:
    "Lane-first chat over the Crowe Logic gateway, with spend and data-handling policy visible on every turn.",
  icons: { icon: "/brand/crowe-logic-mark.png" },
};

export const viewport: Viewport = {
  themeColor: "#080a0d",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
