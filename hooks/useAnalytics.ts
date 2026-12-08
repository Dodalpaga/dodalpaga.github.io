// hooks/useAnalytics.ts
import { useEffect, useCallback } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCookieConsent } from './useCookieConsent';

let visitorId: string | null = null;
// Set after the first network failure: the API is down (in dev, usually
// because the local backend is not running), so stop trying until reload.
let analyticsDown = false;

// Initialiser le visitor_id une seule fois
if (typeof window !== 'undefined') {
  visitorId = localStorage.getItem('visitor_id');
  if (!visitorId) {
    visitorId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    localStorage.setItem('visitor_id', visitorId);
  }
}

export function useAnalytics() {
  const { hasConsent } = useCookieConsent();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Fonction de tracking réutilisable
  const trackEvent = useCallback(
    async (eventType: string, eventName?: string, customPage?: string) => {
      if (hasConsent !== true || analyticsDown) {
        return;
      }

      const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
      if (!apiUrl) {
        return;
      }

      const url =
        customPage ||
        pathname +
          (searchParams?.toString() ? `?${searchParams.toString()}` : '');

      try {
        const response = await fetch(
          `${apiUrl.replace(/\/$/, '')}/analytics/track`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              page: url,
              event_type: eventType,
              event_name: eventName || '',
              visitor_id: visitorId,
            }),
          },
        );

        if (!response.ok) {
          console.warn(
            'Analytics tracking failed:',
            response.status,
            response.statusText,
          );
        }
      } catch {
        analyticsDown = true;
        console.info(
          `Analytics API unreachable at ${apiUrl}; tracking disabled until reload.`,
        );
      }
    },
    [hasConsent, pathname, searchParams],
  );

  // Track page views automatiquement
  useEffect(() => {
    if (hasConsent === true) {
      trackEvent('page_view');
    }
  }, [hasConsent, pathname, searchParams, trackEvent]);

  return { trackEvent };
}
