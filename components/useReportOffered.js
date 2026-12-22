'use client';

import { useEffect, useState } from 'react';

/* "Something not working?" only after Shroudly itself went wrong, for a day
 * (electron/report-check.js offered): the same answer on every screen. */
export default function useReportOffered() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e || !e.reportOffered) return undefined;
    e.reportOffered().then((v) => setOn(!!v)).catch(() => {});
    return e.onReportOffered ? e.onReportOffered((v) => setOn(!!v)) : undefined;
  }, []);
  return on;
}
