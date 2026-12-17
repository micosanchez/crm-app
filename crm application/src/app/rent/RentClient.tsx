'use client';
import { useEffect, useState } from 'react';
import BookingFlow from './BookingFlow';

type Initial = Parameters<typeof BookingFlow>[0]['initial'];

/** Reads the URL in the browser so /rent can be a static page served from the CDN. */
export default function RentClient() {
  const [initial, setInitial] = useState<Initial | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const g = (k: string) => q.get(k);
    setInitial({
      package: g('package'), date: g('date'), embed: g('embed') === '1', resume: g('resume'), token: g('token'), promo: g('code') ?? g('promo'),
      utm: { source: g('utm_source'), medium: g('utm_medium'), campaign: g('utm_campaign'), ref: g('ref'), fbclid: g('fbclid'), gclid: g('gclid'), fbp: g('fbp'), fbc: g('fbc') },
    });
  }, []);
  // empty until the URL is read, one render after the bundle runs
  return initial ? <BookingFlow initial={initial} /> : <div aria-busy="true" style={{ minHeight: 480 }} />;
}
