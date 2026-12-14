import { notFound } from 'next/navigation';

/**
 * `/preview/*` are design-review routes, not product surfaces: they render
 * fixtures and one of them reads the catalog directly. In development they are
 * the only way to look at the card/detail work without a session, but in
 * production they must not exist at all.
 *
 * Guarding in the segment layout covers every preview route in one place, so a
 * new preview page cannot be added and accidentally shipped.
 */
export default function PreviewLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NODE_ENV === 'production') notFound();
  return children;
}
