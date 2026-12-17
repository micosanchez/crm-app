import type { Metadata } from 'next';
import RentClient from './RentClient';
import { TOTE_FONTS } from '@/components/ToteBrand';

export const metadata: Metadata = {
  title: 'Rent moving totes — Sanchez Junk & Haul Co.',
  description: 'Rent sturdy moving totes delivered to your door in Lincoln Park, Taylor, Allen Park and Downriver MI. Pick your dates, we deliver and pick up.',
  robots: { index: true, follow: true },
};

// Runs while the JS bundle downloads: starts the catalog request (BookingFlow's prefetched() picks it up)
// and, when embedded, paints the dark background right away so the iframe never flashes white.
const EARLY = `try{var q=new URLSearchParams(location.search),p=q.get('package'),u='/api/public/rentals/catalog'+(p?'?package='+encodeURIComponent(p):'');window.__rentCatalog={url:u,res:fetch(u)};if(q.get('embed')==='1')document.documentElement.style.background=document.body.style.background='#2a0712'}catch(e){}`;

/** PUBLIC booking page, static on the CDN (URL params are read in the browser by RentClient). Also embeddable: /rent?embed=1 inside an iframe on sanchezhaulco.com/tote-rental. */
export default function RentPage() {
  return (
    <>
      <link rel="stylesheet" href={TOTE_FONTS} />
      <script dangerouslySetInnerHTML={{ __html: EARLY }} />
      <RentClient />
    </>
  );
}
