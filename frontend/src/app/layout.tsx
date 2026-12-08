import type { Metadata } from "next";
import { Providers } from "@/lib/providers";
import { MobileLayoutGate } from "@/components/mobile/MobileLayoutGate";
import "./globals.css";

export const metadata: Metadata = {
  title: "Planted",
  description: "Your personal plant journal",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-stone-50">
        <Providers>
          <MobileLayoutGate>{children}</MobileLayoutGate>
        </Providers>
      </body>
    </html>
  );
}
