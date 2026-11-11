import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'e2ecg',
  description: 'Evidence-grounded AI video generation and fact-checking',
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
