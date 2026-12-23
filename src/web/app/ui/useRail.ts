import { useEffect, useState } from 'react';

export function useRail(query: string): boolean {
  const [rail, setRail] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setRail(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [query]);
  return rail;
}
