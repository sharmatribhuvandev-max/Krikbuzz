import { useEffect, useState } from 'react';
import type { FeedStatus } from './live';

/**
 * The status shown on screen. Once offline, the screen stays "offline" until the feed is
 * live again: on phones the network state flaps (airplane mode with Wi-Fi scanning,
 * captive portals), and following every flap made the offline note jump in and out.
 */
export function nextShownStatus(shown: FeedStatus, actual: FeedStatus): FeedStatus {
  if (shown === 'offline' && actual !== 'live') return 'offline';
  return actual;
}

export function useShownStatus(actual: FeedStatus): FeedStatus {
  const [shown, setShown] = useState(actual);
  useEffect(() => setShown((prev) => nextShownStatus(prev, actual)), [actual]);
  return shown;
}
