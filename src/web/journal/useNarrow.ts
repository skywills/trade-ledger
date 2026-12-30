import { useEffect, useState } from "react";

/** Width below which wide tables are replaced by stacked cards. */
export const NARROW_QUERY = "(max-width: 640px)";

/** True while the viewport is phone-sized. False where there is no window. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}
