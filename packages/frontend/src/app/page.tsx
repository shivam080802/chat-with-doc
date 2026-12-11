import { redirect } from 'next/navigation';

/** Phase 1 adds session-aware routing (signed-out users go to /login). */
export default function HomePage() {
  redirect('/documents');
}
