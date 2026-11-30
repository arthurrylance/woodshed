import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "woodshed — practice any song",
  description: "Split a song into stems, and get its key, chords, tuning and pentatonic positions for guitar practice.",
};

export const viewport: Viewport = { themeColor: "#0f0f0e", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
