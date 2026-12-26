import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Enterprise AI Gateway — Sovereign LLM Proxy & FinOps Control Plane",
  description:
    "Sovereign OpenAI-compatible AI proxy, UU PDP privacy firewall, multi-provider router/failover engine, Rupiah FinOps control center, and immutable compliance audit plane.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen antialiased overflow-x-hidden">
        {children}
      </body>
    </html>
  );
}
