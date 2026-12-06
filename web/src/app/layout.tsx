import type { Metadata, Viewport } from "next";
import "./globals.css";
import { NoZoom } from "@/components/NoZoom";

export const metadata: Metadata = {
  title: "EPG Browser",
  description: "Fast IPTV programme guide for thousands of channels",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0d1420",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body><NoZoom />{children}</body>
    </html>
  );
}
