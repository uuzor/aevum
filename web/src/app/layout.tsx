import type { Metadata } from "next";
import { Inter, Inter_Tight, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Providers } from "./providers";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const interTight = Inter_Tight({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-inter-tight", display: "swap" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-jetbrains", display: "swap" });

/* Runs before the body paints: a stored choice wins, otherwise the OS decides. */
const applyTheme = `(function(){try{var s=localStorage.getItem("aevum-pay-theme");var t=s==="light"||s==="dark"?s:(window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");document.documentElement.dataset.payTheme=t;}catch(e){}})();`;

export const metadata: Metadata = {
  title: { default: "Aevum Pay", template: "%s · Aevum Pay" },
  description: "Send, save and receive tUSD8 on QDay Aevum.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // `suppressHydrationWarning` is for the theme attribute alone: the script above
  // writes it before React sees the tree, so the mismatch is expected.
  return (
    <html
      lang="en"
      className={`${inter.variable} ${interTight.variable} ${jetbrains.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: applyTheme }} />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
