import type { Metadata } from 'next';
import BookClient from './BookClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Pick a day — Sanchez Junk & Haul Co.', robots: { index: false, follow: false } };

/** PUBLIC: the customer picks a time for an accepted quote's job. Token = the quote's signing token. */
export default function BookPage({ params }: { params: { token: string } }) {
  return <BookClient token={params.token} />;
}
