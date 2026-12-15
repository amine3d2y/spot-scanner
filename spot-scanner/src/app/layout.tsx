import type { Metadata } from "next";
import "./globals.css";
import AlertsBell from "@/components/AlertsBell";
import Nav from "@/components/Nav";

export const metadata: Metadata = {
  title: "Spot Scanner",
  description: "مساعد قرار لمسح سوق Binance Spot واقتراح مناطق الشراء",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;700&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
        />
      </head>
      <body className="min-h-screen bg-bg pb-10">
        <header className="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
            <span className="num text-base font-semibold tracking-tight text-ink">Spot Scanner</span>
            <Nav />
            <AlertsBell />
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
        <div
          role="note"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel py-2 text-center text-xs text-mute"
        >
          أداة مساعدة وليست نصيحة مالية
        </div>
      </body>
    </html>
  );
}
